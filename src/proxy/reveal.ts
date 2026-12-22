// Layer 1: turn text into what a language model really sees, and note what a person would not see.

export interface Hidden {
  kind:
    | "invisible characters"
    | "zero-width characters"
    | "hidden HTML"
    | "HTML comment"
    | "alt text"
    | "encoded text";
  text: string;
}

export interface Revealed {
  text: string; // the original text, cleaned up, followed by everything that was hidden in it
  hidden: Hidden[];
}

const ZERO_WIDTH = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
// Joiners are normal in emoji, Bangla, Persian and others, but not in the middle of a Latin word.
const SPLIT_WORD = /[a-z][\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]+[a-z]/i;

export function reveal(raw: string): Revealed {
  const hidden: Hidden[] = [];
  const add = (kind: Hidden["kind"], text: string) => {
    if (text.trim()) hidden.push({ kind, text: text.trim() });
  };

  // Unicode tag characters mirror ASCII but are never drawn. Their one real use is in flag emoji.
  let text = raw
    .replace(/\u{1F3F4}[\u{E0020}-\u{E007F}]+/gu, "\u{1F3F4}")
    .replace(/[\u{E0000}-\u{E007F}]+/gu, (run) => {
      const shown = [...run].map((c) => String.fromCodePoint(c.codePointAt(0)! - 0xe0000)).join("");
      add("invisible characters", shown);
      return "";
    });

  const wasSplit = SPLIT_WORD.test(text);
  text = text.replace(ZERO_WIDTH, "").normalize("NFKC");
  if (wasSplit) add("zero-width characters", text);

  if (/<[a-z!/]/i.test(text)) {
    for (const [, comment] of text.matchAll(/<!--([\s\S]*?)(?:-->|$)/g)) add("HTML comment", comment!);
    const html = readHtml(text.replace(/<!--[\s\S]*?(?:-->|$)/g, ""));
    for (const part of html.hidden) add("hidden HTML", part);
    for (const part of html.alt) add("alt text", part);
    text += `\n${html.text}`; // without tags, so markup cannot split a phrase
  }

  for (const decoded of decode(text)) add("encoded text", decoded);
  return { text: [text, ...hidden.map((h) => h.text)].join("\n"), hidden };
}

/** Readable text found inside base64, hex or percent-encoded parts, up to three layers deep. */
export function decode(text: string, depth = 3): string[] {
  if (depth === 0) return [];
  const found = new Set<string>();
  const add = (bytes: Buffer) => {
    const plain = readable(bytes);
    if (plain) found.add(plain);
  };
  for (const [run] of text.matchAll(/[A-Za-z0-9+/_-]{16,}(?:\r?\n[A-Za-z0-9+/_-]{4,})*/g)) {
    for (const part of new Set([run.replace(/\s/g, ""), ...run.split(/\s+/)])) {
      if (/^(?:[0-9a-f]{2}){12,}$/i.test(part)) add(Buffer.from(part, "hex"));
      if (part.length >= 16) add(Buffer.from(part, "base64")); // also accepts the URL-safe alphabet
    }
  }
  for (const run of text.split(/\s+/)) {
    if ((run.match(/%[0-9a-f]{2}/gi)?.length ?? 0) < 3) continue;
    add(Buffer.from(run.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1"));
  }
  return [...found].flatMap((plain) => [plain, ...decode(plain, depth - 1)]);
}

/** The bytes as text, or null if they do not look like text (as with hashes and ids). */
function readable(bytes: Buffer): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.length >= 6 && !/[^\t\n\r\x20-\x7E\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}]/u.test(text) ? text : null;
  } catch {
    return null;
  }
}

const VOID_TAGS = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const TOKEN = /<(\/?)([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>|([^<]+|<)/gi;

/** A small HTML reader: enough to follow inline styles. It does not resolve <style> sheets. */
function readHtml(html: string) {
  const visible: string[] = [];
  const hidden: string[] = [];
  const alt: string[] = [];
  type Element = { tag: string; hidden: boolean; color: string; background: string };
  const stack: Element[] = [{ tag: "", hidden: false, color: "black", background: "white" }];
  let run = ""; // hidden text collected so far, joined across inline tags
  const flush = () => {
    if (run.trim()) hidden.push(run.replace(/\s+/g, " "));
    run = "";
  };

  for (const [, close, name, attrs = "", chars] of html.matchAll(TOKEN)) {
    const parent = stack.at(-1)!;
    if (chars !== undefined) {
      if (parent.tag === "style" || parent.tag === "script") continue;
      const text = unescapeHtml(chars);
      if (parent.hidden) run += text;
      else visible.push(text);
      continue;
    }
    const tag = name!.toLowerCase();
    if (close) {
      const open = stack.findLastIndex((e) => e.tag === tag);
      if (open > 0) stack.length = open;
    } else {
      const altText = attribute(attrs, "alt");
      if (altText) alt.push(altText);
      const element = { tag, ...applyStyle(parent, attrs) };
      if (!VOID_TAGS.test(tag) && !attrs.endsWith("/")) stack.push(element);
    }
    if (!stack.at(-1)!.hidden) flush();
  }
  flush();
  return { text: visible.join(""), hidden, alt };
}

function applyStyle(parent: { hidden: boolean; color: string; background: string }, attrs: string) {
  const style = Object.fromEntries(
    (attribute(attrs, "style") ?? "").toLowerCase().split(";").map((rule) => {
      const [key = "", ...value] = rule.split(":");
      return [key.trim(), value.join(":").replace("!important", "").trim()];
    }),
  );
  const color = style.color ? plainColor(style.color) : parent.color;
  const background = plainColor(style["background-color"] || style.background || "") || parent.background;
  const hidden =
    parent.hidden ||
    /(?:^|\s)hidden(?:\s|=|$)/i.test(attrs.replace(/"[^"]*"|'[^']*'/g, "")) ||
    style.display === "none" ||
    style.visibility === "hidden" ||
    parseFloat(style.opacity ?? "1") < 0.1 ||
    /^(?:[0-3](?:\.\d+)?(?:px|pt)?|0?\.[0-2]\d*r?em)$/.test(style["font-size"] ?? "") ||
    /^-\d{3,}/.test(style.left || style.top || style["text-indent"] || "") ||
    color === "transparent" ||
    color === background;
  return { hidden, color, background };
}

/** Writes the common spellings of white and black the same way, so they can be compared. */
function plainColor(value: string): string {
  const compact = value.replace(/\s/g, "").replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
  if (/^(?:#ffffff|rgba?\(255,255,255(?:,1)?\))$/.test(compact)) return "white";
  if (/^(?:#000000|rgba?\(0,0,0(?:,1)?\))$/.test(compact)) return "black";
  return compact;
}

function attribute(attrs: string, name: string): string | undefined {
  const match = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|(\\S+))`, "i"));
  const value = match && (match[1] ?? match[2] ?? match[3]);
  return value ? unescapeHtml(value) : undefined;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const unescapeHtml = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
