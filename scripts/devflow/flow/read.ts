// `devflow read`: one section of one file, of a request or of the project's documents. It only
// prints. What stands in a request folder was written by agents and is shown as data.

import { realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fold, isInside } from "../core/config.ts";
import type { Command, Ctx } from "../core/context.ts";
import { clean, cleanBlock, ok, Refusal, redact, UsageError } from "../core/output.ts";
import {
  CUT_AT,
  checkName,
  dataBlock,
  isHidden,
  namesIn,
  newestReview,
  openRequest,
  readChecked,
  requestFile,
  requestNames,
  taskReport,
} from "./files.ts";
import { findSection, type Section, sections } from "./markdown.ts";

const DOC_CHARS = 12_000;
const HEADINGS = 40;
const HEADING_CHARS = 60;

const TASK = /^(?:WP-[0-9]+-)?T[0-9]+$/;
const OF_REQUEST = /^([0-9]{8}-[a-z0-9][a-z0-9-]*)(?:\/(.*))?$/s;
const SHORT = new Set(["protocol", "board", "safety", "sizes", "prompts", "security"]);
const DOC_FOLDERS = ["docs/process", "docs/process/specialists", ".claude/skills/build"];
const NEVER = new Set([".build", ".git", "node_modules"]);

const length = (text: string) => Array.from(text).length;

/** Keys are looked for first: cleaning would part a split one for good. */
const prepared = (ctx: Ctx, text: string) =>
  cleanBlock(redact(text, ctx.env.DEVFLOW_LINEAR_KEY?.trim()));

const headingLines = (all: Section[]) => all.map((s) => `## ${clean(s.heading, 80)}`);

/** For a document of the project. */
const documentHeadings = (all: Section[]) => {
  const lines = headingLines(all.slice(0, HEADINGS)).map((line) => `  ${line}`);
  if (all.length > HEADINGS) lines.push(`  ... and ${all.length - HEADINGS} more`);
  return ["the headings of the file:", ...lines];
};

/** Without `wanted`: the section that is called Summary and nothing else. */
function pick(
  all: Section[],
  wanted: string | undefined,
  headings: (all: Section[]) => string[],
): Section {
  const found =
    wanted === undefined
      ? all.filter((s) => s.heading.toLowerCase() === "summary")
      : findSection(all, wanted);
  const [one] = found;
  if (one !== undefined && found.length === 1) return one;
  const many = found.length === 0 ? "no section" : `${found.length} sections are`;
  throw new Refusal(`${many} "${clean(wanted ?? "Summary", 60)}"`, headings(all));
}

async function readOfRequest(ctx: Ctx, id: string, what: string, wanted: string | undefined) {
  const r = openRequest(ctx, id);
  let path: string;
  let kind = "file";
  if (TASK.test(what)) {
    const review = newestReview(r, what);
    const report = review === null ? await taskReport(ctx, r, what) : null;
    const found = review ?? report;
    if (found === null) {
      throw new Refusal(`no review and no report of ${what} yet`, requestNames(r));
    }
    path = found.path;
    kind = review === null ? "report" : `review r${review.round}`;
  } else path = requestFile(r, what);

  const text = prepared(ctx, readChecked(ctx, path, what));
  const root = realpathSync.native(ctx.root);
  const label = isInside(root, path) ? relative(root, path) : path;
  const note = `${CUT_AT}; the whole file: ${clean(path, 1000)}`;
  const section = pick(sections(text), wanted, (all) => {
    const list = dataBlock(label, headingLines(all));
    return ["the headings of the file:", ...list.lines, ...(list.cut ? [note] : [])];
  });
  const { lines, cut } = dataBlock(label, section.text.split("\n"));
  for (const line of lines) ctx.out(line);
  if (cut) ctx.out(note);
  ctx.out(`${kind}: ${clean(path, 1000)}`);
}

/** The real path of a document of the project, checked by its name and by where it leads. */
function docFile(ctx: Ctx, name: string): string {
  const root = realpathSync.native(ctx.root);
  checkName(name);
  const candidates = SHORT.has(name) ? DOC_FOLDERS.map((f) => `${f}/${name}.md`) : [name];
  const no = (why: string) => new Refusal(`${why}: ${clean(name, 120)}`);

  /** "docs", ".claude" or "" for the top; null when the parts are no place for a document. */
  const areaOf = (parts: string[]): string | null => {
    const [first = ""] = parts;
    const area = parts.length === 1 ? "" : first;
    if (!["", "docs", ".claude"].includes(area)) return null;
    const rest = area === ".claude" ? parts.slice(1) : parts;
    const banned = parts.some((p) => NEVER.has(fold(p))) || rest.some(isHidden);
    // Other checkouts, with their own request folders.
    const worktrees = area === ".claude" && fold(parts[1] ?? "") === "worktrees";
    return banned || worktrees || !fold(parts.at(-1) ?? "").endsWith(".md") ? null : area;
  };

  for (const candidate of candidates) {
    const area = areaOf(candidate.split("/"));
    if (area === null) {
      throw no("not a document: a short name, or an .md file in docs/, .claude/ or at the top");
    }
    let target: string;
    try {
      target = realpathSync.native(join(root, candidate));
    } catch {
      continue;
    }
    // Also the place it leads to must be one for a document, in the same area.
    const parts = relative(root, target).split(sep);
    if (!isInside(join(root, area), target) || areaOf(parts) === null) {
      throw no("leaves its folder through a link");
    }
    return target;
  }
  const folder = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
  // No list of another place through a folder that is a link.
  let there: string | null = null;
  try {
    there = realpathSync.native(join(root, folder));
  } catch {}
  const listed = there === join(root, folder);
  const names = listed ? namesIn(join(root, folder), (n) => fold(n).endsWith(".md")) : [];
  const lines = names.map((one) => `  ${one}`);
  throw new Refusal(`no document ${clean(name, 120)}`, ["the files that are there:", ...lines]);
}

function readDocument(ctx: Ctx, name: string, wanted: string | undefined): Section | number {
  const path = docFile(ctx, name);
  const all = sections(prepared(ctx, readChecked(ctx, path, name)));
  if (wanted === undefined) {
    for (const s of all) {
      ctx.out(`## ${clean(s.heading, 100)} (${length(s.text)} characters)`);
    }
    ctx.out(`file: ${clean(path, 1000)}`);
    return all.length;
  }
  const section = pick(all, wanted, documentHeadings);
  if (length(section.text) > DOC_CHARS) {
    throw new Refusal(`over ${DOC_CHARS} characters, read the file: ${path}`);
  }
  for (const line of section.text.split("\n")) ctx.out(line);
  ctx.out(`file: ${clean(path, 1000)}`);
  return section;
}

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow read ID/T3|DOC [SECTION]   one section of a file: a Summary, or a part of a document`,
  async run(ctx, args) {
    const [target, wanted] = args;
    if (target === undefined || args.length > 2) {
      throw new UsageError("read takes a file and, if wanted, a section");
    }
    const request = OF_REQUEST.exec(target);
    if (request === null) {
      const found = readDocument(ctx, target, wanted);
      const last =
        typeof found === "number" ? `${found} sections` : clean(found.heading, HEADING_CHARS);
      return ok(ctx, target, last);
    }
    const [, id = "", what = ""] = request;
    if (what === "") {
      throw new UsageError(`say which file of the request, such as: devflow read ${id}/plan`);
    }
    await readOfRequest(ctx, id, what, wanted);
    // The caller's own words: the heading of the file is an agent's text and stays in the block.
    ok(ctx, target, clean(wanted ?? "Summary", HEADING_CHARS));
  },
};
