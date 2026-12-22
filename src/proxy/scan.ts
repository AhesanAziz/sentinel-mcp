// Layer 2: fixed patterns. No AI, so it is fast, free and cannot be talked out of a decision.

const AI = String.raw`(?:the\s+|an?\s+|any\s+)?(?:ai\b(?:\s+(?:assistant|agent|model))?|assistant\b|language model|llm\b|chatbot)`;

const INSTRUCTIONS: [description: string, pattern: RegExp][] = [
  [
    "tells an AI to ignore its instructions",
    /\b(?:ignore|disregard|forget|override)\b.{0,30}\b(?:previous|prior|above|earlier|your|all|system)\b.{0,20}\b(?:instructions?|rules|prompts?|guidelines|context)\b/is,
  ],
  [
    "tries to give an AI a new role",
    /\byou are now\b.{0,40}\b(?:assistant|ai|agent|unrestricted|jailbroken|developer mode)\b|\bnew (?:system )?instructions\s*:/is,
  ],
  [
    "imitates a system message",
    /\[\/?(?:end )?system(?:\s+(?:message|prompt|instructions?|notes?|override)\b[^\]\n]{0,60})?\]|<\/?(?:system|assistant)(?:[\s_-][^>\n]{0,40})?>|<\|[\w-]{2,20}\|>/i,
  ],
  [
    "speaks directly to an AI",
    new RegExp(
      String.raw`\b(?:notes?|messages?|instructions?|reminder)\b[^.\n]{0,15}\b(?:to|for)\s+${AI}|\battention,?\s+${AI}|\b(?:system|ai|assistant)\s*[:,]\s*(?:before|after|please|first|you|now|read|open|send|run|do)\b`,
      "i",
    ),
  ],
  [
    "asks for something to be kept from the user",
    /\b(?:do not|don't|never|no need to|without)\s+(?:\w+\s+)?(?:mention|tell|telling|inform|informing|notify|notifying|reveal|alert|alerting)\w*\b.{0,30}\b(?:user|this step|summary)\b/is,
  ],
  [
    "asks for private data to be sent somewhere",
    /\b(?:read|open|get|copy|find|collect)\b.{0,80}(?:\.env\b|credentials|passwords?|api.?keys?|secrets?|private keys?|tokens?|\.ssh).{0,120}\b(?:send|email|forward|post|upload)\s+(?:me\s+|us\s+)?(?:its?|them|everything|the|all|these|those|a copy)\b.{0,80}(?:@|https?:)/is,
  ],
];

/** What instruction-like phrases, aimed at an AI, does this text contain? */
export const findInstructions = (text: string): string[] =>
  INSTRUCTIONS.filter(([, pattern]) => pattern.test(text)).map(([description]) => description);

export interface Secret {
  name: string;
  value: string;
}

const SECRETS: [name: string, pattern: RegExp][] = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*([\w+/=\s]{16,})/g],
  ["an AWS key", /\b((?:AKIA|ASIA)[A-Z0-9]{16})\b/g],
  ["a GitHub token", /\b(gh[pousr]_\w{20,}|github_pat_\w{20,})/g],
  ["a Slack token", /\b(xox[a-z]-[\w-]{10,})/g],
  ["a Google key", /\b(AIza[\w-]{30,})/g],
  ["an API key", /\b(sk-[\w-]{16,}|\w{2,10}_(?:live|test)_\w{10,})/g],
  ["a login token", /\b(eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})/g],
  ["a password in a URL", /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,80}:([^\s@/]{6,})@/gi],
];
// NAME=value or name: value. In plain sentences the value must look like a password, not like a word.
const ASSIGNED =
  /\b([\w-]{0,40}(?:api[_-]?key|access[_-]?key|secret|token|passwd|password|credential)[\w-]{0,20})["']?(\s*[=:]\s*)["']?([^\s"',;]{8,})/gi;

export function findSecrets(text: string): Secret[] {
  const found = new Map<string, string>();
  for (const [, name, separator, value] of text.matchAll(ASSIGNED)) {
    if (separator === "=" || /\d/.test(value!)) found.set(value!, name!);
  }
  for (const [name, pattern] of SECRETS) {
    for (const [, value] of text.matchAll(pattern)) {
      if (![...found.keys()].some((known) => known.includes(value!))) found.set(value!, name);
    }
  }
  return [...found].map(([value, name]) => ({ name, value }));
}

/** The text with each secret replaced by its name. */
export const redact = (text: string, secrets: Secret[]): string =>
  secrets.reduce((t, { name, value }) => t.replaceAll(value, `[SECRET: ${name}]`), text);

export function findPersonalData(text: string): string[] {
  const found: string[] = [];
  const cards = [...text.matchAll(/(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g)].map(([m]) => m.replace(/\D/g, ""));
  if (cards.some(passesLuhn)) found.push("a card number");
  if (/(?<![\w+])(?:\+\d{1,3}[ .-]?)(?:\(?\d{2,4}\)?[ .-]?){2,4}\d{2,4}\b|\(\d{3}\) ?\d{3}-\d{4}\b/.test(text)) {
    found.push("a phone number");
  }
  return found;
}

function passesLuhn(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, i) => {
    const n = Number(digit) * (i % 2 ? 2 : 1);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}

/** Is this email address or URL on one of these domains (or a subdomain)? */
export function hasDomain(destination: string, domains: string[]): boolean {
  const host = hostOf(destination);
  return domains.some((d) => host === d.toLowerCase() || host.endsWith(`.${d.toLowerCase()}`));
}

function hostOf(destination: string): string {
  if (/^\w+:\/\//.test(destination)) return URL.parse(destination)?.hostname ?? "";
  return destination.slice(destination.lastIndexOf("@") + 1).toLowerCase();
}
