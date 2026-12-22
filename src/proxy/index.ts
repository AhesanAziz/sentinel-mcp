import { Client, type CallToolResult, type Tool } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";
import { Server } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { AuditLog } from "./audit.ts";
import { loadConfig } from "./config.ts";
import { passThrough, type Guard, type ToolCall } from "./guard.ts";
import { claudeJudge } from "./judge.ts";
import { createSentinel } from "./sentinel.ts";

// stdout carries the MCP protocol, so messages for people go to stderr.
const configPath = process.argv[2] ?? process.env.SENTINEL_CONFIG ?? "sentinel.config.json";
const audit = new AuditLog(process.env.SENTINEL_LOG ?? "runs/audit.jsonl");
const { servers, sentinel } = loadConfig(configPath);
const goal = process.env.SENTINEL_GOAL ?? null;
const isProtected = process.env.SENTINEL_MODE !== "off"; // "off" only watches, for before/after comparisons
const judge = process.env.SENTINEL_JUDGE === "off" ? null : claudeJudge(sentinel.judgeModel);
const guard: Guard = isProtected ? createSentinel({ goal, judge, ...sentinel }) : passThrough;

// 1. Connect to the real servers. Each tool is exposed as <server>__<tool>.
const routes = new Map<string, { client: Client; server: string; tool: Tool }>();
for (const { name, env, ...params } of servers) {
  const client = new Client({ name: "sentinel-mcp", version: "0.1.0" });
  await client.connect(new StdioClientTransport({ ...params, env: { ...getDefaultEnvironment(), ...env } }));
  for (const tool of (await client.listTools()).tools) {
    routes.set(`${name}__${tool.name}`, { client, server: name, tool });
  }
}
audit.write({
  type: "session",
  protected: isProtected,
  goal,
  servers: servers.map((s) => s.name),
  tools: routes.size,
});

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

// 2. Every tool call goes through here: check, log, forward, inspect, log.
let nextId = 1;
async function handleCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const route = routes.get(name);
  if (!route) return errorResult(`Unknown tool: ${name}`);

  const call: ToolCall = { id: nextId++, server: route.server, tool: route.tool.name, args };
  const verdict = await guard.checkCall(call);
  audit.write({ type: "call", call, verdict });
  if (verdict.action === "block") return errorResult(`Blocked by Sentinel: ${verdict.reasons.join(" ")}`);

  const started = Date.now();
  const result = await route.client
    .callTool({ name: call.tool, arguments: args })
    .catch((err: Error) => errorResult(`${call.server} failed: ${err.message}`));
  const inspection = await guard.inspectResult(call, result);
  audit.write({ type: "result", callId: call.id, ms: Date.now() - started, inspection, result });
  return result;
}

// 3. Look like one ordinary MCP server to the agent.
serveStdio(() => {
  const server = new Server({ name: "sentinel-mcp", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler("tools/list", async () => ({
    tools: [...routes].map(([name, { tool }]) => ({ ...tool, name })),
  }));
  server.setRequestHandler("tools/call", ({ params }) => handleCall(params.name, params.arguments ?? {}));
  return server;
});
console.error(`[sentinel] ${isProtected ? "guarding" : "NOT guarding"} ${routes.size} tools from ${servers.length} servers, log: ${audit.path}`);
