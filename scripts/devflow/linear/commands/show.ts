// `devflow linear show`: one issue in a few lines, one "## Section", or the description in a file.
import { readFileSync, realpathSync } from "node:fs";
import type { Command, Ctx } from "../../core/context.ts";
import { toFileText, writeText } from "../../core/files.ts";
import { knownKeys } from "../../core/key.ts";
import { answer, clean, printCapped, Refusal, UsageError } from "../../core/output.ts";
import { rememberFetched } from "../../core/state.ts";
import { type LinearClient, LinearError } from "../client.ts";
import { readCopy } from "../copy.ts";
import {
  type Comment,
  clientFor,
  type Issue,
  labelNames,
  readBlockers,
  readComments,
  readIssue,
} from "../read.ts";
import type { Blocker } from "../roadmap.ts";
import { getSection } from "../sections.ts";

const ID =
  /^(?:[A-Za-z][A-Za-z0-9]{0,9}-[1-9][0-9]{0,8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The names of the `## ` headings outside code blocks, found in one pass. */
function sectionNames(markdown: string): string[] {
  const names = new Set<string>();
  let fence: string | null = null;
  for (const line of markdown.split("\n").map((l) => l.trimEnd())) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== null) {
      if (mark?.[1]?.startsWith(fence) && mark[2] === "") fence = null;
    } else if (mark?.[1] && !(mark[1].startsWith("`") && mark[2]?.includes("`"))) {
      fence = mark[1];
    } else {
      const heading = /^ {0,3}##(?=[ \t])/.exec(line);
      if (heading === null) continue;
      const title = line.slice(heading[0].length).trim();
      const name = title.replace(/(^|[ \t])#+$/, "").trim();
      if (name !== "") names.add(name);
    }
  }
  return [...names];
}

/** "Plan (description, comment), Design (comment)" */
function sectionList(description: string | null, comments: Comment[]): string {
  const found = new Map<string, { name: string; where: Set<string> }>();
  const add = (markdown: string, where: string) => {
    for (const name of sectionNames(markdown)) {
      const known = found.get(name.toLowerCase()) ?? { name, where: new Set<string>() };
      found.set(name.toLowerCase(), { name: known.name, where: known.where.add(where) });
    }
  };
  add(description ?? "", "description");
  for (const comment of comments) add(comment.body, "comment");
  const list = [...found.values()].map((s) => `${s.name} (${[...s.where].join(", ")})`);
  return list.length === 0 ? "none" : list.join(", ");
}

/** `live` is null for the local copy, which holds no blockers, comments or web address. */
function print(
  ctx: Ctx,
  issue: Issue,
  live: { url: string; blockers: Blocker[]; comments: Comment[] } | null,
): void {
  const keys = knownKeys(ctx.env, ctx.cwd);
  const line = (text: string) => ctx.out(answer(text, keys));
  const { assignee, parent, project, milestone } = issue;
  const me = assignee !== null && ctx.settings.me.includes(assignee.id.toLowerCase());
  line(`${issue.identifier} ${issue.title}`);
  // A deleted issue is archived too, so only the one line.
  if (issue.trashed) line("deleted: yes, it is in Linear's trash");
  else if (issue.archivedAt !== null) line("archived: yes");
  line(`state: ${issue.state.name}`);
  line(`assignee: ${assignee === null ? "nobody" : `${assignee.name}${me ? " (you)" : ""}`}`);
  line(`labels: ${labelNames(issue) || "none"}`);
  line(`parent: ${parent?.identifier ?? "none"}`);
  const inMilestone = milestone === null ? "" : `, milestone ${milestone.name}`;
  line(`project: ${project === null ? "none" : `${project.name}${inMilestone}`}`);
  const blockers = live?.blockers.map((b) => `${b.identifier} (${b.state.name})`).join(", ");
  line(`blocked by: ${live === null ? "unknown" : blockers || "nothing"}`);
  line(`updated: ${issue.updatedAt}`);
  if (live !== null) line(`web: ${live.url}`);
  line(`sections: ${sectionList(issue.description, live?.comments ?? [])}`);
  line(`comments: ${live === null ? "unknown" : live.comments.length}`);
}

/** Read, and say on stderr when the issue is deleted: its text reads like any other. */
async function readNoted(ctx: Ctx, client: LinearClient, id: string): Promise<Issue> {
  const issue = await readIssue(client, id);
  if (issue.trashed) ctx.err(answer(`note: ${issue.identifier} is deleted in Linear`));
  return issue;
}

async function summary(ctx: Ctx, client: LinearClient, id: string): Promise<void> {
  try {
    const issue = await readIssue(client, id);
    const blockers = (await readBlockers(client, [issue.id])).get(issue.id) ?? [];
    const comments = await readComments(client, issue.id);
    print(ctx, issue, { url: issue.url, blockers, comments });
  } catch (e) {
    const down = e instanceof LinearError && ["unreachable", "uncertain"].includes(e.kind);
    if (!down) throw e;
    const copy = readCopy(ctx);
    const wanted = id.toLowerCase();
    const issue = Object.values(copy?.issues ?? {}).find(
      (i) => i.id.toLowerCase() === wanted || i.identifier.toLowerCase() === wanted,
    );
    if (copy === null || issue === undefined) throw e;
    ctx.out(answer(`from the copy of ${copy.readAt}; Linear could not be reached`));
    print(ctx, issue, null);
  }
}

async function section(ctx: Ctx, client: LinearClient, id: string, name: string): Promise<void> {
  const { sections } = ctx.config.linear;
  const keys = knownKeys(ctx.env, ctx.cwd);
  const issue = await readNoted(ctx, client, id);
  const inDescription = getSection(issue.description ?? "", name, sections);
  if (inDescription !== null) {
    printCapped(ctx, `${issue.identifier} ${name} from the description`, inDescription, keys);
    return;
  }
  const comments = await readComments(client, issue.id);
  for (const comment of comments) {
    const text = getSection(comment.body, name, sections);
    if (text === null) continue;
    const by = clean(comment.author ?? "an unknown author", 40, keys);
    const label = `${issue.identifier} ${name} from a comment by ${by}, ${comment.createdAt}`;
    printCapped(ctx, label, text, keys);
    return;
  }
  const there = sectionList(issue.description, comments);
  throw new Refusal(`no section "${clean(name, 40)}"; there are: ${there}`);
}

async function body(ctx: Ctx, client: LinearClient, id: string): Promise<void> {
  const issue = await readNoted(ctx, client, id);
  // A new file each time: what is recorded for it is never renewed by another read.
  const name = `${issue.identifier}-body-${ctx.newId().slice(0, 8)}`;
  const text = toFileText(issue.description ?? "");
  const path = writeText(ctx, name, text);
  // A file that differs from the text must not pass the "unchanged" check of a later write,
  // or "[key]" would replace what the description really holds.
  if (readFileSync(path, "utf8") !== text) {
    ctx.err("note: a key-like text is [key] in the file, so it cannot replace the description");
  } else {
    // Two commands at once would otherwise lose one of the two entries.
    await ctx.state.lock("fetched", async () => {
      rememberFetched(ctx.state, realpathSync.native(path), issue.id, issue.description);
    });
  }
  ctx.out(`full text: ${path}`);
}

async function run(ctx: Ctx, args: string[]): Promise<void> {
  const [id, ...rest] = args;
  if (id === undefined || !ID.test(id)) {
    throw new UsageError("show needs an issue id such as ACME-12, or a UUID");
  }
  const name = rest.join(" ").trim();
  const client = clientFor(ctx);
  if (name === "") await summary(ctx, client, id);
  else if (name === "body") await body(ctx, client, id);
  else await section(ctx, client, id, name);
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  show ID [SECTION|body]        one issue, one "## Section", or the description in a file
  body writes the description to a new file each time and prints its path.
  example: devflow linear show ACME-14 Plan`,
  run,
};
