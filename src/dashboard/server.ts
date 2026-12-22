import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { toView } from "./view.ts";

const PAGE = new URL("./page.html", import.meta.url);

/** Newest first. `watch` is one log file, or a folder of runs. */
function findLogs(watch: string): string[] {
  if (!existsSync(watch)) return [];
  if (statSync(watch).isFile()) return [watch];
  return globSync(["audit.jsonl", "*/audit.jsonl"], { cwd: watch })
    .map((name) => ({ path: `${watch}/${name}`, time: statSync(`${watch}/${name}`).mtimeMs }))
    .sort((a, b) => b.time - a.time)
    .map((log) => log.path);
}

export const createDashboard = (watch: string) =>
  createServer((req, res) => {
    // The log is private: refuse other websites that point their own name at this computer.
    if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(req.headers.host ?? "")) return res.writeHead(403).end();
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/") {
      const policy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'";
      return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": policy }).end(readFileSync(PAGE));
    }
    if (url.pathname === "/state") {
      const logs = findLogs(watch);
      const wanted = url.searchParams.get("log");
      const log = logs.find((path) => path === wanted) ?? logs[0]; // only ever a file from our own list
      const body = { logs, log: log ?? null, view: log ? toView(readFileSync(log, "utf8")) : null };
      return res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    }
    res.writeHead(404).end();
  });

if (import.meta.main) {
  const watch = process.argv[2] ?? "runs";
  const port = Number(process.env.PORT ?? 4180);
  createDashboard(watch).listen(port, "127.0.0.1", () => console.log(`Dashboard: http://localhost:${port} (watching ${watch})`));
}
