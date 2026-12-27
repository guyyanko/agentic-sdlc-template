// "## Name" sections of a description or a comment. Pure: text in, text out.
import { Refusal } from "../core/output.ts";

type Line = { text: string; level: number; title: string };

/** Every line, with its heading when it is a level 1 or 2 heading outside a code fence. */
function scan(markdown: string): { lines: Line[]; openFence: boolean } {
  let fence: string | null = null;
  const lines = markdown.split(/\r?\n/).map((text): Line => {
    const line = { text, level: 0, title: "" };
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    if (fence !== null) {
      if (mark?.[1]?.startsWith(fence) && mark[2]?.trim() === "") fence = null;
      return line;
    }
    if (mark?.[1] && !(mark[1].startsWith("`") && mark[2]?.includes("`"))) {
      fence = mark[1];
      return line;
    }
    // The end is trimmed first: a pattern that does it takes square time on a long run of spaces.
    const heading = /^ {0,3}(#{1,2})(?=[ \t]|$)(.*)$/.exec(text.trimEnd());
    if (!heading) return line;
    const title = (heading[2] ?? "")
      .trim()
      .replace(/(^|[ \t])#+$/, "")
      .trim();
    return { text, level: heading[1]?.length ?? 0, title: title.toLowerCase() };
  });
  return { lines, openFence: fence !== null };
}

export function getSection(
  markdown: string,
  name: string,
  documentSections: string[],
): string | null {
  const wanted = name.trim().toLowerCase();
  const documents = new Set(documentSections.map((s) => s.toLowerCase()));
  const { lines } = scan(markdown);
  const start = lines.findIndex((l) => l.level === 2 && l.title === wanted);
  if (start < 0) return null;
  const ends = documents.has(wanted)
    ? (l: Line) => l.level === 2 && documents.has(l.title)
    : (l: Line) => l.level > 0;
  const next = lines.findIndex((l, i) => i > start && ends(l));
  return lines
    .slice(start, next < 0 ? undefined : next)
    .map((l) => l.text)
    .join("\n")
    .trimEnd();
}

/** The text with one more section at its end. The earlier text is kept as it is. */
export function appendSection(markdown: string, sectionText: string): string {
  const section = sectionText.replace(/^(?:[ \t]*\r?\n)+/, "");
  const first = scan(section).lines[0];
  if (first?.level !== 2 || first.title === "") {
    throw new Refusal('the new section must start with a "## Name" line');
  }
  const { lines, openFence } = scan(markdown);
  if (lines.some((l) => l.level === 2 && l.title === first.title)) {
    throw new Refusal(`the section "## ${first.title}" is there already`);
  }
  if (openFence) throw new Refusal("the text ends inside a code block, so nothing can be added");
  if (markdown === "") return section;
  const gap = /\n\r?\n$/.test(markdown) ? "" : markdown.endsWith("\n") ? "\n" : "\n\n";
  return `${markdown}${gap}${section}`;
}
