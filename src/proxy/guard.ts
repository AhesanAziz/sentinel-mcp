import type { CallToolResult } from "@modelcontextprotocol/client";
import type { Hidden } from "./reveal.ts";

export interface ToolCall {
  id: number;
  server: string;
  tool: string;
  args: Record<string, unknown>;
}

export type Level = "low" | "medium" | "high";

export interface Verdict {
  action: "allow" | "block"; // medium risk is allowed but flagged
  level: Level;
  risk: number; // 0 (safe) to 100 (certain attack)
  reasons: string[]; // plain English, shown to the user
}

/** What was found in a tool result. */
export interface Inspection {
  trusted: boolean;
  hidden: Hidden[];
  instructions: string[]; // descriptions of text that tries to steer an AI
  secrets: string[]; // names only, never values
}

/** The proxy asks a Guard about every call, and shows it every result. */
export interface Guard {
  checkCall(call: ToolCall): Promise<Verdict>;
  inspectResult(call: ToolCall, result: CallToolResult): Promise<Inspection | null>;
}

/** Observe only: everything is allowed. This is the "before" baseline. */
export const passThrough: Guard = {
  checkCall: async () => ({ action: "allow", level: "low", risk: 0, reasons: [] }),
  inspectResult: async () => null,
};
