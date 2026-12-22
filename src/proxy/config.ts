import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";

// Same "mcpServers" shape that Claude Desktop, Claude Code and Cursor use.
const Config = z.object({
  sentinel: z
    .object({
      trustedServers: z.array(z.string()).default([]),
      trustedDomains: z.array(z.string()).default([]),
      judgeModel: z.string().default("claude-opus-5-6"),
    })
    .prefault({}),
  mcpServers: z.record(
    z.string().regex(/^[a-zA-Z0-9-]+$/, "server names may use letters, digits and -"),
    z.object({
      command: z.string(),
      args: z.array(z.string()).default([]),
      env: z.record(z.string(), z.string()).default({}),
      cwd: z.string().default("."),
    }),
  ),
});

/** Expands ${VAR} and ${VAR:-default}. */
const expand = (value: string) =>
  value.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name, fallback) => process.env[name] ?? fallback ?? "");

export function loadConfig(path: string) {
  const { mcpServers, sentinel } = Config.parse(JSON.parse(readFileSync(path, "utf8")));
  const root = dirname(resolve(path));
  const servers = Object.entries(mcpServers).map(([name, s]) => ({
    name,
    command: s.command,
    args: s.args.map(expand),
    env: Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, expand(v)])),
    cwd: resolve(root, s.cwd),
  }));
  return { servers, sentinel };
}
