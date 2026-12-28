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
