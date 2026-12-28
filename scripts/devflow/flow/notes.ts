// `notes.md` of a request: what the coordinator adds to the prompts of this one request, for all
// of them or for one role, prompt or task. Pure: text in, text out. It is an instruction, not data.
import { clean } from "../core/output.ts";
import { withoutFences } from "./markdown.ts";
import { ROLES } from "./prompts.ts";

export const MAX_NOTES_CHARS = 8000;

/** The heading of the section that every prompt gets. */
const ALL = "All";

/** What the headings of one request may name. */
export type Known = {
  prompts: string[];
  /** Tasks, work packages and milestones. */
  subjects: string[];
};

export type Wanted = {
  role: string;
  prompt: string;
  /** The task, work package or milestone of this prompt; "" when it has none. */
  subject: string;
};

export type Notes = { text: string; problems: string[] };

/** What no text that goes into a prompt may hold: it would switch off what follows it. */
export const MARKS: [string, RegExp][] = [
  ["a comment mark (<!-- or -->)", /<!--|-->/],
  ["<![", /<!\[/],
  ["[//]:", /\[\/\/\]:/],
];

/** A fence line at the start of a text, also behind a list or quote mark. */
export const STARTS_FENCE = /^[ \t]*(?:(?:>[ \t]*)|(?:[-+*]|\d+[.)])[ \t]+)*(?:`{3,}|~{3,})/;

/** A fence that opens behind a list or quote mark. */
const MARKED_FENCE = /^[ \t]*(?:(?:>[ \t]*)|(?:[-+*]|\d+[.)])[ \t]+)+(?:`{3,}(?=[^`\n]*$)|~{3,})/m;
/** The joiner that holds an emoji of several together. */
const EMOJI_JOINER =
  /(?<=\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}]*)\u200D(?=\p{Extended_Pictographic})/gu;

/** Whether a text holds a character the coordinator cannot see; a tab and line ends are fine. */
export const holdsUnseen = (text: string) =>
  /(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(EMOJI_JOINER, ""));

/**
 * A fence in a list item ends with the item, so a line further left than its opening can open a
 * new one, which hides what follows.
 */
function closesFurtherLeft(text: string): boolean {
  let open: { fence: string; indent: number } | null = null;
  for (const line of text.split("\n")) {
    const [, indent = "", fence = "", rest = ""] = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (open === null) {
      if (fence !== "") open = { fence, indent: indent.length };
    } else if (fence.startsWith(open.fence) && rest.trim() === "") {
      if (indent.length < open.indent) return true;
      open = null;
    }
  }
  return false;
}

export const fenceLeftOpen = (text: string) =>
  withoutFences(text, true) !== withoutFences(text, false);

/** The `## ` sections. Fences are not looked at: a heading inside one would hide from the checks. */
function split(markdown: string): {
  before: string[];
  sections: { title: string; body: string }[];
  indented: string[];
} {
  const indented: string[] = [];
  const before: string[] = [];
  const sections: { title: string; lines: string[] }[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    // A reader takes it for a heading, and its text would go on in the section above.
    if (/^[ \t]+##(?:[ \t]|$)/.test(line)) indented.push(line.trim());
    if (/^##(?:[ \t]|$)/.test(line)) sections.push({ title: line.slice(2).trim(), lines: [] });
    else {
      const last = sections.at(-1);
      if (last) last.lines.push(line);
      else before.push(line);
    }
  }
  return {
    indented,
    before,
    sections: sections.map((s) => ({ title: s.title, body: s.lines.join("\n").trim() })),
  };
}

function fits(title: string, known: Known): boolean {
  if (title === ALL || ROLES.includes(title) || known.prompts.includes(title)) return true;
  const [subject = "", role, ...more] = title.split(" ");
  if (more.length > 0 || !known.subjects.includes(subject)) return false;
  return role === undefined || ROLES.includes(role);
}

/**
 * The text of `notes.md` for one prompt, and everything that is wrong with the file. `markdown`
 * is null when there is no file.
 */
export function readNotes(markdown: string | null, known: Known, wanted: Wanted): Notes {
  const how = `under "## ${ALL}" write what every agent of this request must know, or the word none`;
  if (markdown === null)
    return { text: "", problems: [`there is no notes.md: make it, and ${how}`] };
  const problems: string[] = [];
  const { indented, before, sections } = split(markdown);
  for (const line of indented) {
    problems.push(`notes.md: a heading must start at the margin: ${clean(line, 60)}`);
  }
  const loose = before.find((line) => line.trim() !== "" && !/^# /.test(line));
  if (loose !== undefined) {
    problems.push(`notes.md: text before the first "## " heading: ${clean(loose.trim(), 60)}`);
  }

  const bodies = new Map<string, string>();
  for (const { title, body } of sections) {
    const shown = clean(title, 60);
    if (bodies.has(title)) problems.push(`notes.md: the heading "## ${shown}" is there twice`);
    else bodies.set(title, body);
    if (!fits(title, known)) {
      problems.push(
        `notes.md: "## ${shown}" fits no role, prompt, task, work package or milestone`,
      );
    }
    const fence = (what: string) => problems.push(`notes.md, "## ${shown}": a code fence ${what}`);
    if (MARKED_FENCE.test(body)) fence("must not open behind a list or quote mark");
    else if (fenceLeftOpen(body)) fence("is not closed in this section");
    else if (closesFurtherLeft(body)) fence("closes further left than it opens");
  }
  if (!bodies.get(ALL)) problems.push(`notes.md: "## ${ALL}" is missing or empty: ${how}`);

  // A task of a work package also gets the notes of the work package.
  const group = /^(WP-[0-9]+)-T[0-9]+$/.exec(wanted.subject)?.[1];
  const subjects = [group, wanted.subject].filter((s) => s !== undefined && s !== "") as string[];
  const order = [ALL, wanted.role, wanted.prompt];
  for (const subject of subjects) order.push(subject, `${subject} ${wanted.role}`);

  const pasted: string[] = [];
  for (const title of new Set(order)) {
    const body = bodies.get(title);
    if (!body || body === "none") continue;
    for (const [what, pattern] of MARKS) {
      if (pattern.test(body)) {
        problems.push(`notes.md, "## ${clean(title, 60)}": ${what} is not allowed`);
      }
    }
    if (holdsUnseen(body)) {
      problems.push(
        `notes.md, "## ${clean(title, 60)}": an invisible or control character is not allowed`,
      );
    }
    pasted.push(body);
  }
  const text = pasted.join("\n\n") || "none";
  const length = Array.from(text).length;
  if (length > MAX_NOTES_CHARS) {
    problems.push(
      `notes.md: ${length} characters for this prompt, at most ${MAX_NOTES_CHARS} are allowed`,
    );
  }
  return { text, problems };
}
