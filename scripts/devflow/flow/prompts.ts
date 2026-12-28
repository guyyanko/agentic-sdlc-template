// The delegation prompts of `prompts.md`: read strictly, and one of them filled in.
// Pure: text in, text out. Nothing here reads a file.
import { Refusal } from "../core/output.ts";

export type Takes =
  "nothing" | "task" | "new task" | "milestone" | "work package" | "work package or nothing";
export type Prompt = {
  name: string;
  role: string;
  same: boolean;
  background: boolean;
  takes: Takes;
  needs: string[];
  ref: string;
  status: string;
  text: string;
};
export type PromptFile = { prompts: Map<string, Prompt>; paragraphs: Map<string, string> };

export const ROLES = [
  "product-manager",
  "ux-designer",
  "lead-planner",
  "developer",
  "reviewer",
  "gate-checker",
  "product-walker",
];
const TAKES: Takes[] = [
  "nothing",
  "task",
  "new task",
  "milestone",
  "work package",
  "work package or nothing",
];
const HEADERS = ["For", "Takes", "Needs", "Ref", "Status"];
const PARAGRAPHS = [
  "FILES",
  "CODEGRAPH",
  "TEST_QUALITY",
  "UNSLOP",
  "SPECIALIST",
  "NOTES",
  "FROM",
  "NOTE",
  "RETURN",
];
/** Slots of a prompt that are not paragraphs; SAFETY comes from `safety.md`. */
const SLOTS = [
  "ID",
  "KIND",
  "SIZE",
  "REPO_ROOT",
  "REQ_DIR",
  "TASK",
  "MILESTONE",
  "WP",
  "NEW_TASK",
  "PLAN_FILE",
  "BRANCH",
  "WORKTREE",
  "REPORT",
  "LAST_REVIEW",
  "ROUND",
  "SPECIALIST_NAME",
  "REF",
  "STATUS",
];
/** Left out, line and all, when there is nothing for them. */
const OPTIONAL = ["UNSLOP", "SPECIALIST", "FROM", "NOTE"];
/** The value is put under the paragraph. UNSLOP's value only says that it is wanted. */
const WITH_TEXT = ["SPECIALIST", "NOTES", "FROM", "NOTE"];

/** The lines of the return contract, with the slots each must hold. */
const RETURN_LINES: [string, string[]][] = [
  ["STATUS", ["STATUS"]],
  ["REF", ["ID", "REF"]],
  ["BRANCH", []],
  ["REPORT", []],
  ["CHECKS", []],
  ["NOTE", []],
];

const SAFETY_HEADING = "## Block to paste into a brief";
// Also a slot name with spaces inside the brackets, which would otherwise stay in the text.
const ANY_SLOT = /<(?![\s=])[^<>]*>|<\s+[A-Za-z_]+\s*>/g;
const TEXT_SLOT = /<([A-Z_]+)>/g;
const ALONE = /^<([A-Z_]+)>$/;

/** A line of markdown outside a fence, or a whole fenced block. */
type Part = { line: string } | { fence: string; closed: boolean };

function parts(markdown: string): Part[] {
  const out: Part[] = [];
  let open = "";
  let held: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (open === "") {
      const found = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
      if (found === undefined) out.push({ line });
      else {
        open = found;
        held = [];
      }
      continue;
    }
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
    if (close !== undefined && close[0] === open[0] && close.length >= open.length) {
      out.push({ fence: held.join("\n"), closed: true });
      open = "";
    } else held.push(line);
  }
  if (open !== "") out.push({ fence: held.join("\n"), closed: false });
  return out;
}

/**
 * What could mark a part of an instruction as not meant: a comment, or a fence inside it. An agent
 * would take safety rules or notes in there for switched off, or for an example.
 */
function hiding(text: string): string[] {
  const out: string[] = [];
  if (/<!--|-->/.test(text)) out.push("a comment (<!-- or -->) is not allowed");
  if (/<!\[|\[\/\/\]:/.test(text)) out.push("a hidden part (<![ or [//]:) is not allowed");
  // Also one that opens on a list item or in a quote: "- ~~~". Only spaces and tabs before it:
  // "\s" runs over line ends, which takes square time on many blank lines.
  if (/^[ \t]*(?:(?:>[ \t]*)|(?:[-+*]|\d+[.)])[ \t]+)*(?:`{3,}|~{3,})/m.test(text)) {
    out.push("a fence line is not allowed");
  }
  return out;
}

type Section = { title: string; body: Part[] };

/** The `## ` sections; what stands before the first one is the file's introduction. */
function sectionsOf(all: Part[]): Section[] {
  const out: Section[] = [];
  for (const part of all) {
    const title = "line" in part ? /^## (.*)$/.exec(part.line)?.[1] : undefined;
    if (title !== undefined) out.push({ title: title.trim(), body: [] });
    else out.at(-1)?.body.push(part);
  }
  return out;
}

const headerOf = (part: Part) =>
  "line" in part ? /^- \*\*([^*]+?):\*\*(.*)$/.exec(part.line) : null;

const unquoted = (value: string) => value.replace(/^`([^`]*)`$/, "$1");

function readParagraphs(
  section: Section,
  paragraphs: Map<string, string>,
  problems: string[],
): void {
  let name: string | null = null;
  let fences = 0;
  const done = () => {
    if (name !== null && fences !== 1) {
      problems.push(`paragraph ${name}: needs exactly one fence, has ${fences}`);
    }
  };
  for (const part of section.body) {
    if ("fence" in part) {
      if (!part.closed) problems.push(`paragraph ${name ?? "?"}: a fence is not closed`);
      if (name === null) problems.push("Paragraphs: a fence stands before the first ### name");
      else if (fences++ === 0) paragraphs.set(name, part.fence.trim());
      continue;
    }
    const heading = /^### (.*)$/.exec(part.line)?.[1]?.trim();
    if (heading !== undefined) {
      done();
      if (!PARAGRAPHS.includes(heading)) problems.push(`paragraph ${heading}: unknown name`);
      if (paragraphs.has(heading)) problems.push(`paragraph ${heading}: the name is used twice`);
      name = heading;
      fences = 0;
    } else if (part.line.trim() !== "") {
      problems.push(`paragraph ${name ?? "?"}: text outside its fence: ${part.line.trim()}`);
    }
  }
  done();
}

function readPrompt(section: Section, problems: string[]): Prompt {
  const name = section.title;
  const say = (what: string) => problems.push(`prompt ${name}: ${what}`);
  const header = new Map<string, string>();
  const fences: string[] = [];
  for (const part of section.body) {
    if ("fence" in part) {
      if (!part.closed) say("a fence is not closed");
      fences.push(part.fence);
      continue;
    }
    const found = headerOf(part);
    if (found === null) {
      if (part.line.trim() !== "") say(`text outside its fence: ${part.line.trim()}`);
      continue;
    }
    const [, key = "", value = ""] = found;
    if (!HEADERS.includes(key)) say(`unknown header line "${key}"`);
    else if (header.has(key)) say(`the header line "${key}" is there twice`);
    else header.set(key, value.trim());
  }
  if (!/^[a-z][a-z-]*$/.test(name)) say("a name is lower-case letters and dashes");
  for (const key of ["For", "Takes", "Ref", "Status"]) {
    if (!header.get(key)) say(`no "${key}" line`);
  }
  if (fences.length !== 1) say(`needs exactly one fence, has ${fences.length}`);

  const forLine = header.get("For") ?? "";
  const fresh = /^a new ([a-z-]+)(, in the background)?$/.exec(forLine);
  const same = /^the same ([a-z-]+)$/.exec(forLine);
  const role = fresh?.[1] ?? same?.[1] ?? "";
  if (forLine !== "" && role === "") say(`"For" is not "a new <role>" or "the same <role>"`);
  else if (role !== "" && !ROLES.includes(role)) say(`unknown role "${role}"`);
  const takes = header.get("Takes") as Takes;
  if (takes && !TAKES.includes(takes)) say(`unknown "Takes": ${takes}`);
  const status = header.get("Status") ?? "";
  if (status && !/^[a-z_]+( \| [a-z_]+)*$/.test(status)) say(`"Status" is not words with "|"`);

  return {
    name,
    role,
    same: same !== null,
    background: fresh?.[2] !== undefined,
    takes,
    needs: (header.get("Needs") ?? "")
      .split(",")
      .map((need) => unquoted(need.trim()))
      .filter((need) => need !== ""),
    ref: unquoted(header.get("Ref") ?? ""),
    status,
    text: (fences[0] ?? "").trim(),
  };
}

/** The slots D3 requires of a prompt. */
function required(prompt: Prompt): string[] {
  if (prompt.same) return ["NOTES", "NOTE", "FROM", "RETURN"];
  const out = ["SAFETY", "FILES", "NOTES", "NOTE", "FROM", "RETURN"];
  const { role } = prompt;
  if (["lead-planner", "developer", "reviewer"].includes(role)) out.push("SPECIALIST");
  if (["lead-planner", "developer", "reviewer", "gate-checker"].includes(role)) {
    out.push("CODEGRAPH");
  }
  if (role === "developer") out.push("UNSLOP");
  if (role === "developer" || role === "reviewer") out.push("TEST_QUALITY");
  return out;
}

function checkPrompt(
  prompt: Prompt,
  paragraphs: Map<string, string>,
  used: Set<string>,
  problems: string[],
): void {
  const say = (what: string) => problems.push(`prompt ${prompt.name}: ${what}`);
  const own = (slot: string, where: string) => {
    if (slot === "REF" || slot === "STATUS") say(`<${slot}> belongs in RETURN only (${where})`);
    if (slot === "SPECIALIST_NAME" && prompt.name !== "request-review") {
      say(`<SPECIALIST_NAME> belongs in request-review only (${where})`);
    }
  };
  for (const [whole] of prompt.text.matchAll(ANY_SLOT)) {
    const slot = /^<([A-Z_]+)>$/.exec(whole)?.[1];
    if (slot === "SAFETY" || (slot !== undefined && PARAGRAPHS.includes(slot))) continue;
    if (slot === undefined || !SLOTS.includes(slot)) say(`unknown slot ${whole}`);
    else own(slot, "its text");
  }
  for (const what of hiding(prompt.text)) say(what);
  const alone = new Set<string>();
  const lines = prompt.text.split("\n");
  for (const line of lines) {
    const slot = ALONE.exec(line)?.[1];
    if (slot === "SAFETY" || (slot !== undefined && PARAGRAPHS.includes(slot))) {
      if (alone.has(slot)) say(`<${slot}> stands twice`);
    }
    if (slot !== undefined) alone.add(slot);
    for (const [, name = ""] of line.matchAll(TEXT_SLOT)) {
      if (name !== "SAFETY" && !PARAGRAPHS.includes(name)) continue;
      if (line !== `<${name}>`) say(`<${name}> must stand alone on its line`);
      if (name === "SAFETY") continue;
      used.add(name);
      if (!paragraphs.has(name)) say(`the paragraph ${name} is missing`);
    }
  }
  for (const slot of required(prompt)) {
    if (!alone.has(slot)) say(`the slot <${slot}> is missing`);
  }
  if (alone.has("RETURN") && lines.at(-1) !== "<RETURN>") say("<RETURN> must be the last line");
  for (const [whole] of [prompt.ref, ...prompt.needs].join(" ").matchAll(ANY_SLOT)) {
    const slot = whole.slice(1, -1);
    if (!SLOTS.includes(slot)) say(`unknown slot ${whole} in a header line`);
    else own(slot, "a header line");
  }
}

function checkParagraph(name: string, text: string, problems: string[]): void {
  const say = (what: string) => problems.push(`paragraph ${name}: ${what}`);
  if (text === "") say("is empty");
  for (const what of hiding(text)) say(what);
  for (const [whole] of text.matchAll(ANY_SLOT)) {
    const slot = whole.slice(1, -1);
    if (!SLOTS.includes(slot)) say(`unknown slot ${whole}`);
    else if (name !== "RETURN" && (slot === "REF" || slot === "STATUS")) {
      say(`<${slot}> belongs in RETURN only`);
    } else if (slot === "SPECIALIST_NAME") say("<SPECIALIST_NAME> belongs in request-review only");
  }
  if (name !== "RETURN") return;
  const lines = text.split("\n");
  for (const [start, slots] of RETURN_LINES) {
    const line = lines.find((one) => one.startsWith(`${start}:`));
    if (line === undefined) say(`no ${start}: line`);
    else {
      for (const slot of slots) {
        if (!line.includes(`<${slot}>`)) say(`no ${start}: line with <${slot}>`);
      }
    }
  }
}

/** Read the whole file. Every problem is named at once, in `details`. */
export function parsePrompts(markdown: string): PromptFile {
  const prompts = new Map<string, Prompt>();
  const paragraphs = new Map<string, string>();
  const problems: string[] = [];
  let headings = 0;
  for (const section of sectionsOf(parts(markdown))) {
    const keys = section.body.map((part) => headerOf(part)?.[1]).filter((key) => key !== undefined);
    if (keys.includes("For")) {
      const prompt = readPrompt(section, problems);
      if (prompts.has(prompt.name)) problems.push(`prompt ${prompt.name}: the name is used twice`);
      else prompts.set(prompt.name, prompt);
    } else if (keys.some((key) => HEADERS.includes(key as string))) {
      problems.push(`prompt ${section.title}: no "For" line`);
    } else if (section.title === "Paragraphs") {
      if (headings++ > 0) problems.push("the heading Paragraphs is there twice");
      readParagraphs(section, paragraphs, problems);
    }
  }
  const used = new Set<string>();
  for (const prompt of prompts.values()) checkPrompt(prompt, paragraphs, used, problems);
  for (const [name, text] of paragraphs) {
    checkParagraph(name, text, problems);
    if (PARAGRAPHS.includes(name) && !used.has(name)) {
      problems.push(`paragraph ${name}: no prompt uses it`);
    }
  }
  if (prompts.size === 0) problems.push("no prompt: no section has a For line");
  if (problems.length > 0) throw new Refusal("prompts.md cannot be used", problems);
  return { prompts, paragraphs };
}

/** What the block must still say, whatever a project changed in it. */
const SAFETY_LINES: [string, RegExp][] = [
  ["never commit on main", /\bnever\b[^\n]*\bmain\b/i],
  ["never git push", /\bnever\b[^\n]*\bgit push\b/i],
  ["never read .env", /\bnever\b[^\n]*\.env\b/i],
  [
    "leave board.md, needs-user.md and the backlog to the coordinator",
    /\b(?:no|not|never)\b[^\n]*board\.md[^\n]*needs-user\.md[^\n]*backlog/i,
  ],
];

/** The block of `safety.md` that every prompt carries, without its own heading. */
export function safetyBlock(safetyMd: string): string {
  const refuse = (details: string[]) => new Refusal("safety.md has no safety block", details);
  const all = parts(safetyMd);
  const at = all.findIndex((part) => "line" in part && part.line.trimEnd() === SAFETY_HEADING);
  if (at < 0) throw refuse([`no "${SAFETY_HEADING}" heading`]);
  let fence: Part | undefined;
  for (const part of all.slice(at + 1)) {
    if ("line" in part && part.line.startsWith("## ")) break;
    if ("fence" in part) {
      fence = part;
      break;
    }
  }
  if (fence === undefined || !("fence" in fence) || !fence.closed) {
    throw refuse([`no closed fence under "${SAFETY_HEADING}"`]);
  }
  const block = fence.fence
    .trim()
    .replace(/^## [^\n]*(\n|$)/, "")
    .trim();
  if (block === "") throw refuse(["the block is empty"]);
  const hidden = hiding(block);
  if (hidden.length > 0) throw refuse(hidden);
  const missing = SAFETY_LINES.filter(([, line]) => !line.test(block));
  if (missing.length > 0) throw refuse(missing.map(([what]) => `no line says: ${what}`));
  return block;
}

/**
 * One prompt with its values put in. `values` is keyed by slot name without the brackets. Each value
 * is put in once: what it holds is never read as a slot.
 */
export function fillPrompt(file: PromptFile, name: string, values: Record<string, string>): string {
  const prompt = file.prompts.get(name);
  if (prompt === undefined) {
    throw new Refusal(`no prompt called ${JSON.stringify(name)}`, [...file.prompts.keys()]);
  }
  const missing = new Set<string>();
  const given = (slot: string) => (Object.hasOwn(values, slot) ? values[slot] : undefined);
  const needed = (slot: string): string => {
    const value = given(slot);
    if (value === undefined || value.trim() === "") {
      missing.add(`<${slot}> has no value`);
      return "";
    }
    return value;
  };
  // A function as the replacement: "$&" in a value stays "$&".
  const put = (text: string, extra: Record<string, string> = {}) =>
    text.replace(TEXT_SLOT, (_, slot: string) => extra[slot] ?? needed(slot));

  /** The lines that take the place of a slot standing alone, or null to leave its line out. */
  const block = (slot: string): string | null => {
    if (slot === "SAFETY") return needed(slot);
    if (OPTIONAL.includes(slot)) {
      const value = given(slot);
      if (value === undefined) missing.add(`<${slot}> has no value`);
      if (value === undefined || value.trim() === "") return null;
    }
    const paragraph = file.paragraphs.get(slot) ?? "";
    const text =
      slot === "RETURN"
        ? put(paragraph, { REF: put(prompt.ref), STATUS: prompt.status })
        : put(paragraph);
    return WITH_TEXT.includes(slot) ? `${text}\n${needed(slot)}` : text;
  };

  const out: string[] = [];
  let dropped = false;
  for (const line of prompt.text.split("\n")) {
    const slot = ALONE.exec(line)?.[1];
    if (slot === "SAFETY" || (slot !== undefined && PARAGRAPHS.includes(slot))) {
      const filled = block(slot);
      if (filled === null) dropped = true;
      else {
        out.push(filled);
        dropped = false;
      }
      continue;
    }
    // A line left out between two blank lines would leave a gap of two.
    if (dropped && line === "" && out.at(-1) === "") continue;
    dropped = false;
    out.push(put(line));
  }
  if (missing.size > 0) throw new Refusal(`the prompt ${name} cannot be filled`, [...missing]);
  return `${out.join("\n")}\n`;
}
