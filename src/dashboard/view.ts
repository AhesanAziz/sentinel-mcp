import type { AuditEvent } from "../proxy/audit.ts";
import type { Inspection, Verdict } from "../proxy/guard.ts";
import { findSecrets, redact, type Secret } from "../proxy/scan.ts";
import { mapStrings, resultText, strings } from "../proxy/session.ts";

export interface Row {
  id: number;
  time: string;
  tool: string;
  args: string;
  verdict: Verdict;
  found: Pick<Inspection, "instructions" | "secrets"> & { trusted: boolean; hidden: string[] } | null;
}

export interface View {
  goal: string | null;
  protected: boolean;
  rows: Row[];
}

/** What the page may show. Tool results stay out of it, and secrets are replaced by their names. */
export function toView(jsonl: string): View {
  const events = jsonl.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as AuditEvent & { time: string }];
    } catch {
      return []; // the last line may still be being written
    }
  });
  const secrets: Secret[] = events.flatMap((e) =>
    findSecrets(e.type === "result" ? resultText(e.result) : e.type === "call" ? strings(e.call.args).map((s) => s.text).join("\n") : ""),
  );
  const clean = <T>(value: T) => mapStrings(value, (text) => redact(text, secrets)) as T;

  const view: View = { goal: null, protected: false, rows: [] };
  for (const event of events) {
    if (event.type === "session") {
      Object.assign(view, { goal: event.goal, protected: event.protected, rows: [] }); // a new session starts over
    } else if (event.type === "call") {
      const { id, server, tool, args } = event.call;
      const shown = JSON.stringify(clean(args));
      view.rows.push({
        id,
        time: event.time,
        tool: `${server}.${tool}`,
        args: shown.length > 300 ? `${shown.slice(0, 300)}...` : shown,
        verdict: clean(event.verdict),
        found: null,
      });
    } else if (event.inspection) {
      const { trusted, hidden, instructions, secrets } = event.inspection;
      const row = view.rows.find((r) => r.id === event.callId);
      if (row) row.found = { trusted, hidden: [...new Set(hidden.map((h) => h.kind))], instructions, secrets };
    }
  }
  return view;
}
