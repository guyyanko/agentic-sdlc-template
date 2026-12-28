// Reading the markdown of a request's files: what a reader sees, and what is code.

/** The text without its fenced blocks. A fence that is not closed hides only when asked not to. */
export function withoutFences(text: string, keepUnclosed: boolean): string {
  const out: string[] = [];
  let fence = "";
  let held: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (fence === "") {
      // Also one that opens on a list item: "- ```".
      const open = /^\s*(?:(?:[-+*]|\d+[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
      if (open === undefined) out.push(line);
      else {
        fence = open;
        held = [line];
      }
      continue;
    }
    held.push(line);
    const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
    if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) fence = "";
  }
  if (fence !== "" && keepUnclosed) out.push(...held);
  return out.join("\n");
}

/** What a reader sees: a comment or a fence that is not closed hides all that follows it. */
export const readable = (text: string) =>
  withoutFences(text.replace(/<!--[\s\S]*?(?:-->|$)/g, ""), false)
    .split("\n")
    .filter((line) => !/^(?: {4}|\t)/.test(line))
    .join("\n");

/** The text without its fenced blocks and inline code. */
export const outsideCode = (text: string) =>
  withoutFences(text, true).replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, " ");

/** The first "<...>" with a space or a bar inside. It may run over a line, not over a blank one. */
export const templateSlot = (text: string) =>
  [...text.matchAll(/<(?![\s!])[^<>]*>/g)]
    .map((found) => found[0])
    .find((slot) => /[ |\n]/.test(slot) && !/\n[ \t]*\n/.test(slot));

/** A "## " section; `text` starts with its heading line. */
export type Section = { heading: string; text: string };

const FENCE_OPEN = /^\s*(?:(?:[-+*]|\d+[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;

/** A heading in a code fence is none. A section ends at the next "## " or "# " heading. */
export function sections(markdown: string): Section[] {
  const found: { heading: string; lines: string[] }[] = [];
  let open: { heading: string; lines: string[] } | null = null;
  let fence = "";
  for (const line of markdown.split(/\r?\n/)) {
    if (fence !== "") {
      const close = FENCE_CLOSE.exec(line)?.[1];
      if (close !== undefined && close[0] === fence[0] && close.length >= fence.length) fence = "";
    } else {
      // The end is trimmed first: a pattern that does it takes square time on many spaces.
      const heading = /^ {0,3}(#{1,2})(?=[ \t]|$)(.*)$/.exec(line.trimEnd());
      if (heading) {
        open = null;
        if (heading[1] === "##") {
          const title = (heading[2] ?? "")
            .trim()
            .replace(/(^|[ \t])#+$/, "")
            .trim();
          open = { heading: title, lines: [] };
          found.push(open);
        }
      } else fence = FENCE_OPEN.exec(line)?.[1] ?? "";
    }
    open?.lines.push(line);
  }
  return found.map((s) => ({ heading: s.heading, text: s.lines.join("\n").trimEnd() }));
}

/** By the number of a heading, or by the start of its words, with or without that number. */
export function findSection(all: Section[], wanted: string): Section[] {
  const start = wanted.trim().toLowerCase();
  if (start === "") return [];
  const number = /^(\d+)\.?$/.exec(start)?.[1];
  return all.filter(({ heading }) => {
    const title = heading.replace(/[`*]/g, "").toLowerCase();
    if (number !== undefined) return /^(\d+)(?!\.?\d)/.exec(title)?.[1] === number;
    const words = title.replace(/^\d+(?:\.\d+)*[.):]?\s+/, "");
    return title.startsWith(start) || words.startsWith(start);
  });
}
