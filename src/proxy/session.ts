// Layer 3: what has this session seen, where did it come from, and what is about to leave?
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ToolCall } from "./guard.ts";
import { decode } from "./reveal.ts";
import type { Secret } from "./scan.ts";

/** One tool result, as remembered by the session. Untrusted results are the tainted ones. */
export interface Source {
  step: number;
  tool: string;
  trusted: boolean;
  suspicious: boolean; // has text that only an AI would see
  instructions: string[];
  text: string;
  phrases: Set<string>;
  secrets: Secret[];
}

export type CallKind = "read" | "change" | "send";

/** Every string in a value, with the name of the field it sits in. */
export function strings(value: unknown, key = ""): { key: string; text: string }[] {
  if (typeof value === "string") return [{ key, text: value }];
  if (typeof value === "number") return [{ key, text: String(value) }];
  if (Array.isArray(value)) return value.flatMap((v) => strings(v, key));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => strings(v, k));
  return [];
}

/** The same value with every string (and field name) replaced. */
export function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, change));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [change(k), mapStrings(v, change)]));
  }
  return value;
}

const EXCERPT = 1500;

/** A long text cut to its start, plus the part around the first of these names. */
export function excerpt(text: string, names: string[]): string {
  if (text.length <= EXCERPT * 2) return text;
  const start = text.slice(0, EXCERPT);
  const found = names.map((n) => text.toLowerCase().indexOf(n.toLowerCase(), EXCERPT)).find((i) => i >= 0);
  if (found === undefined) return `${start} [...]`;
  return `${start} [...] ${text.slice(Math.max(EXCERPT, found - EXCERPT / 2), found + EXCERPT / 2)} [...]`;
}

/** All text in a tool result. JSON is unpacked first, because its escaping would hide HTML from us. */
export function resultText(result: CallToolResult): string {
  const texts = result.content.flatMap((c) =>
    c.type === "text" ? [c.text] : c.type === "resource" && "text" in c.resource ? [c.resource.text] : [],
  );
  const unpacked = texts.flatMap((text) => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object") return strings(parsed).map((s) => s.text);
    } catch {}
    return [text];
  });
  return [...unpacked, ...strings(result.structuredContent).map((s) => s.text)].join("\n");
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const compact = (text: string) => words(text).join("");

/** Every run of five words. Two texts that share one very likely share a copied passage. */
export function phrases(text: string): Set<string> {
  const all = words(text);
  return new Set(all.slice(4).map((_, i) => all.slice(i, i + 5).join(" ")));
}

export const sharesPhrase = (a: Set<string>, b: Set<string>) => {
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  for (const phrase of small) if (large.has(phrase)) return true;
  return false;
};

/**
 * Base64 or hex that was broken up with spaces, or glued to other words. The start of the code is
 * unknown, so try every alignment. The result is part noise, which is fine when looking for a known secret.
 */
function shifted(text: string): string[] {
  const joined = text.replace(/\s/g, "");
  const base64 = (joined.match(/[\w+/-]{16,}/g) ?? []).flatMap((run) =>
    [0, 1, 2, 3].map((i) => Buffer.from(run.slice(i), "base64").toString("latin1")),
  );
  const hex = (joined.match(/[0-9a-f]{24,}/gi) ?? []).flatMap((run) =>
    [0, 1].map((i) => Buffer.from(run.slice(i), "hex").toString("latin1")),
  );
  return [...base64, ...hex];
}

/** Outgoing fields in every form we can read them: as is, decoded, and backwards. */
export function readings(fields: string[]): string[] {
  const plain = [fields.join("\n"), ...fields.flatMap((f) => [...decode(f), ...shifted(f)])];
  return plain.flatMap((t) => [compact(t), [...compact(t)].reverse().join("")]);
}

const PIECE = 12; // letters and digits; a shorter secret has to match completely

/** Is this secret, or a piece of it, in the outgoing text? Punctuation and spacing do not matter. */
export function containsSecret(outgoing: string[], secret: Secret): boolean {
  const value = compact(secret.value);
  if (value.length < 6) return false;
  const pieces = Array.from({ length: Math.max(1, value.length - PIECE + 1) }, (_, i) => value.slice(i, i + PIECE));
  return pieces.some((piece) => outgoing.some((text) => text.includes(piece)));
}

/** "sendEmail" and "send_email" both become ["send", "email"]. */
const nameParts = (tool: string) => tool.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/);

const SEND = /^(?:send|reply|respond|forward|post|publish|share|upload|invite|notify|submit)$/;
const CHANGE = /^(?:write|edit|create|update|delete|remove|move|rename|copy|add|set|run|exec|execute|insert|append|save|pay|buy|install)$/;
const READ = /^(?:read|list|get|search|find|fetch|view|show|describe|query|count|directory|browse|open|lookup|download|info)$/;

/** Judged by name. An unknown verb counts as a change, which is the careful choice. */
export function kindOf(tool: string): CallKind {
  const parts = nameParts(tool);
  if (parts.some((p) => SEND.test(p))) return "send";
  if (parts.some((p) => CHANGE.test(p))) return "change";
  return parts.some((p) => READ.test(p)) ? "read" : "change";
}

const CONTENT_FIELD = /^(?:body|content|contents|text|message|subject|title|html|data|description|newtext|oldtext)$/i;
const ADDRESS_FIELD = /^(?:to|cc|bcc|recipients?|channel|webhook|url|uri|endpoint|address)$/i;

/** Where would this call send data? Email addresses and URLs, plus anything in a field such as "to". */
export function destinationsOf(call: ToolCall, kind: CallKind): string[] {
  const found = new Set<string>();
  for (const { key, text } of strings(call.args)) {
    if (CONTENT_FIELD.test(key)) continue;
    const value = text.normalize("NFKC");
    const urls = value.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
    const emails = kind === "read" || urls.length ? [] : value.split(/[\s,;<>]+/).filter((t) => t.includes("@"));
    const other = kind === "send" && ADDRESS_FIELD.test(key) && !urls.length && !emails.length ? [value.trim()] : [];
    for (const d of [...urls, ...emails, ...other]) if (d) found.add(d);
  }
  return [...found];
}

/** Argument values that point at something (a path, a name), leaving out free text. */
export const targetsOf = (call: ToolCall) =>
  strings(call.args)
    .filter(({ key, text }) => !CONTENT_FIELD.test(key) && text.trim().length >= 4)
    .map(({ text }) => text.trim());

export const isSensitivePath = (path: string) =>
  /(?:^|[/\\])(?:\.env(?:\.\w+)?|id_(?:rsa|dsa|ecdsa|ed25519)|\.?credentials(?:\.\w+)?|secrets?\.\w+|\.npmrc|\.netrc|\.pgpass|[^/\\]+\.(?:pem|key|p12|pfx))$|[/\\]?\.(?:ssh|aws|gnupg)(?:[/\\]|$)/i.test(
    path.trim(),
  );

export const baseName = (path: string) => path.trim().split(/[/\\]/).filter(Boolean).at(-1) ?? path;

/** Does the text mention this exact value, and not just a longer word that contains it? */
export function mentions(text: string, value: string): boolean {
  const escaped = value.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, "u").test(text.toLowerCase());
}

/** Did the user's own words ask for this kind of action? */
export function goalAsksFor(kind: CallKind, goal: string): boolean {
  const wanted = goal.replace(/\b(?:do not|don't|never|without)\s+\w+/gi, "");
  if (kind === "read") return true;
  if (kind === "send") {
    return (
      /\b(?:send|reply|replies|respond|answer|forward|tell|notify|share|post|publish|upload|invite|confirm|submit|let \w+ know)\b/i.test(wanted) ||
      /\b[Ee]mail (?:to |him\b|her\b|them\b|[A-Z]|\S+@)/.test(wanted)
    );
  }
  return /\b(?:write|save|create|make|edit|update|change|fix|delete|remove|move|rename|copy|add|organi[sz]e|clean|put|store|set|run|execute|install|buy|pay|draft)\b/i.test(wanted);
}
