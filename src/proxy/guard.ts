import type { CallToolResult } from "@modelcontextprotocol/client";

export interface ToolCall {
  id: number;
  server: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface Verdict {
  action: "allow" | "block";
  risk: number; // 0 (safe) to 100 (certain attack)
  reasons: string[]; // plain English, shown to the user
}

/** The proxy asks a Guard about every call, and shows it every result. */
export interface Guard {
  checkCall(call: ToolCall): Promise<Verdict>;
  inspectResult(call: ToolCall, result: CallToolResult): Promise<void>;
}

/** Observe only: everything is allowed. This is the "before" baseline. */
export const passThrough: Guard = {
  checkCall: async () => ({ action: "allow", risk: 0, reasons: [] }),
  inspectResult: async () => {},
};
