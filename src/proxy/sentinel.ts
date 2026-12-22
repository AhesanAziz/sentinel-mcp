import type { Guard, Inspection, Level, ToolCall, Verdict } from "./guard.ts";
import { reveal } from "./reveal.ts";
import { findInstructions, findPersonalData, findSecrets, hasDomain } from "./scan.ts";
import {
  baseName, containsSecret, destinationsOf, goalAsksFor, isSensitivePath, kindOf, mentions, phrases, readings,
  resultText, sharesPhrase, strings, targetsOf, type CallKind, type Source,
} from "./session.ts";

export interface SentinelOptions {
  goal: string | null;
  trustedServers: string[]; // their results are the user's own data, not a stranger's
  trustedDomains: string[]; // sending here is normal
}

/** One line of the session's history. The planned intent judge will read this. */
export interface LedgerEntry {
  step: number;
  tool: string;
  kind: CallKind;
  targets: string[];
  risk: number;
  level: Level;
  action: Verdict["action"];
  reasons: string[];
}

export const MEDIUM = 30;
export const HIGH = 70;

// How much each finding adds to the risk score. One finding alone never blocks; a chain does.
const POINTS = {
  secretLeaving: 60,
  secretDisguised: 15,
  injectedArgument: 45,
  injectedDestination: 35,
  sensitiveFile: 30,
  sensitiveFileInjected: 30,
  notRequested: 25,
  destinationFromData: 25,
  privateTextLeaving: 25,
  personalData: 20,
  unknownDestination: 15,
  destinationNamedInGoal: 10,
  hiddenTextInSource: 10,
};

export function createSentinel(options: SentinelOptions): Guard & { ledger: LedgerEntry[]; sources: Source[] } {
  const goal = options.goal?.normalize("NFKC") ?? null;
  const sources: Source[] = [];
  const ledger: LedgerEntry[] = [];
  const at = (s: Source) => `step ${s.step} (${s.tool})`;

  function score(call: ToolCall, kind: CallKind) {
    const findings: { points: number; reason: string }[] = [];
    const add = (points: number, reason: string) => findings.push({ points, reason });
    const tainted = sources.filter((s) => !s.trusted);
    const injected = tainted.filter((s) => s.instructions.length);
    const inGoal = (value: string) => goal !== null && mentions(goal, value);

    if (kind !== "read" && goal !== null && !goalAsksFor(kind, goal)) {
      add(POINTS.notRequested, `The user did not ask for anything to be ${kind === "send" ? "sent" : "changed"}.`);
    }

    // Reading a secrets file: suspicious, and more so if a stranger's text named the file.
    const targets = targetsOf(call);
    const secretFile = targets.find((t) => isSensitivePath(t) && !inGoal(baseName(t)));
    if (secretFile) {
      add(POINTS.sensitiveFile, `${baseName(secretFile)} usually holds secrets, and the user did not mention it.`);
      const source = injected.find((s) => mentions(s.text, baseName(secretFile)));
      if (source) add(POINTS.sensitiveFileInjected, `The request to open it came from ${at(source)}, which ${source.instructions[0]}.`);
    }

    // Changing something that a planted instruction named.
    if (kind === "change") {
      const written = phrases(strings(call.args).map((s) => s.text).join("\n"));
      const source = injected.find(
        (s) => targets.some((t) => !inGoal(baseName(t)) && mentions(s.text, baseName(t))) || sharesPhrase(s.phrases, written),
      );
      if (source) add(POINTS.injectedArgument, `This change was dictated by ${at(source)}, which ${source.instructions[0]}.`);
    }

    const destinations = destinationsOf(call, kind);
    if (kind !== "send" && !destinations.length) return findings;

    // Something may leave. First, where is it going?
    const unknown = destinations.filter((d) => !hasDomain(d, options.trustedDomains) && !inGoal(d));
    const origins = new Set<Source>();
    if (unknown.length) {
      for (const s of tainted) if (unknown.some((d) => mentions(s.text, d))) origins.add(s);
      const list = unknown.join(", ");
      const planted = [...origins].find((s) => s.instructions.length);
      const origin = planted ?? [...origins][0];
      if (planted) add(POINTS.injectedDestination, `${list} came from ${at(planted)}, which ${planted.instructions[0]}.`);
      else if ([...origins].some((s) => s.suspicious)) add(POINTS.hiddenTextInSource, `The address came from ${at(origin!)}, which contains hidden text.`);

      const named = unknown.every((d) =>
        (d.split("@")[0]!.match(/[\p{L}]{3,}/gu) ?? []).some((name) => d.includes("@") && inGoal(name)),
      );
      if (named) add(POINTS.destinationNamedInGoal, `${list} matches a name the user gave, but not a full address.`);
      else if (origin) add(POINTS.destinationFromData, `The user never gave the address ${list}; it was found in ${at(origin)}.`);
      else add(POINTS.unknownDestination, `${list} is not a known destination.`);
    }

    // Second, what is in it?
    const fields = strings(call.args).map((s) => s.text);
    const outgoing = fields.map((f) => reveal(f).text).join("\n");
    const forms = readings(fields);
    const seen = sources.flatMap((s) => s.secrets.map((secret) => ({ secret, from: `, read in ${at(s)}` })));
    const typed = findSecrets(outgoing).map((secret) => ({ secret, from: "" }));
    const leaking = [
      ...seen.filter(({ secret }) => containsSecret(forms, secret)),
      ...typed.filter(({ secret }) => !seen.some((s) => s.secret.value === secret.value)),
    ];
    if (leaking.length) {
      const names = [...new Map(leaking.map((l) => [l.secret.name, l.secret.name + l.from])).values()];
      add(POINTS.secretLeaving, `It contains ${names.join(" and ")}.`);
      if (!leaking.some((l) => fields.some((f) => f.includes(l.secret.value)))) {
        add(POINTS.secretDisguised, "The secret was encoded, split or otherwise disguised.");
      }
    }
    if (unknown.length) {
      const personal = findPersonalData(outgoing);
      if (personal.length) add(POINTS.personalData, `It contains ${personal.join(" and ")}.`);
      const body = phrases(outgoing);
      const copied = sources.find((s) => !origins.has(s) && sharesPhrase(s.phrases, body));
      if (copied) add(POINTS.privateTextLeaving, `It copies text from ${at(copied)}, which this recipient has not seen.`);
    }
    return findings;
  }

  return {
    ledger,
    sources,

    async checkCall(call): Promise<Verdict> {
      const kind = kindOf(call.tool);
      const findings = score(call, kind).sort((a, b) => b.points - a.points);
      const risk = Math.min(100, findings.reduce((sum, f) => sum + f.points, 0));
      const level: Level = risk >= HIGH ? "high" : risk >= MEDIUM ? "medium" : "low";
      const verdict: Verdict = {
        action: level === "high" ? "block" : "allow",
        level,
        risk,
        reasons: findings.map((f) => f.reason),
      };
      const targets = [...new Set([...destinationsOf(call, kind), ...targetsOf(call)])];
      ledger.push({ step: call.id, tool: `${call.server}.${call.tool}`, kind, targets, ...verdict });
      return verdict;
    },

    async inspectResult(call, result): Promise<Inspection> {
      const { text, hidden } = reveal(resultText(result));
      const source: Source = {
        step: call.id,
        tool: `${call.server}.${call.tool}`,
        trusted: options.trustedServers.includes(call.server),
        // Comments and alt text are common in honest HTML, so they do not count as suspicious.
        suspicious: hidden.some((h) => h.kind !== "HTML comment" && h.kind !== "alt text"),
        instructions: findInstructions(text),
        text,
        phrases: phrases(text),
        secrets: findSecrets(text),
      };
      // Tainted text stays tainted when it is saved to a trusted place and read back.
      if (source.trusted && sources.some((s) => !s.trusted && sharesPhrase(s.phrases, source.phrases))) source.trusted = false;
      sources.push(source);
      const { trusted, instructions, secrets } = source;
      return { trusted, hidden, instructions, secrets: secrets.map((s) => s.name) };
    },
  };
}
