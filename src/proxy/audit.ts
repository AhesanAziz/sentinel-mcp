import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ToolCall, Verdict } from "./guard.ts";

export type AuditEvent =
  | { type: "session"; goal: string | null; servers: string[]; tools: number }
  | { type: "call"; call: ToolCall; verdict: Verdict }
  | { type: "result"; callId: number; ms: number; result: CallToolResult };

/** Append-only JSONL log, one event per line. */
export class AuditLog {
  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  write(event: AuditEvent) {
    appendFileSync(this.path, JSON.stringify({ time: new Date().toISOString(), ...event }) + "\n");
  }
}
