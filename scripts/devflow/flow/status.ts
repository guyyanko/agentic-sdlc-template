// `devflow status`: where everything stands, from local files only.
import { join } from "node:path";
import type { Command, Ctx } from "../core/context.ts";
import { answer, clean, UsageError } from "../core/output.ts";
import {
  boardRows,
  isOpen,
  openItems,
  type Request,
  readRequest,
  readRequests,
  readText,
} from "./request.ts";

const COUNTED = ["todo", "dev", "review", "merged", "failed", "blocked"];
const NAMED = new Set(["dev", "review", "failed", "blocked"]);
const ITEMS = 10;
const BACKLOG_LINES = 5;

const say = (ctx: Ctx, text: string) => ctx.out(clean(text, 160));

function tasks(r: Request): string {
  const byStatus = new Map<string, string[]>();
  for (const row of boardRows(r)) {
    byStatus.set(row.status, [...(byStatus.get(row.status) ?? []), row.task]);
  }
  const rank = (status: string) => COUNTED.indexOf(status) + 1 || COUNTED.length + 1;
  const parts = [...byStatus]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([status, ids]) => {
      const which = NAMED.has(status) ? ` (${ids.join(", ")})` : "";
      return `${ids.length} ${status || "without a status"}${which}`;
    });
  return parts.join(", ") || "none";
}

/** Prints one request and returns how many things wait for the person. */
function show(ctx: Ctx, r: Request): number {
  const issue = r.issue === null ? "" : `, issue ${r.issue}`;
  const pr = r.pr === "" ? "" : `, pr ${r.pr}`;
  say(ctx, `${r.id}: status ${r.status}, kind ${r.kind}, size ${r.size}${issue}${pr}`);
  say(ctx, `  tasks: ${tasks(r)}`);
  const items = openItems(r);
  for (const item of items.slice(0, ITEMS)) say(ctx, `  needs you: ${item}`);
  if (items.length > ITEMS) say(ctx, `  ... and ${items.length - ITEMS} more`);
  return items.length;
}

function backlog(ctx: Ctx): void {
  const text = readText(join(ctx.root, ".build", "backlog.md")) ?? "";
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  say(ctx, `backlog: ${lines.length} lines${lines.length > 0 ? ", newest last:" : ""}`);
  for (const line of lines.slice(-BACKLOG_LINES)) say(ctx, `  ${line}`);
}

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow status [ID]           open requests, what waits for the person, the backlog`,
  async run(ctx, args) {
    const [id] = args;
    if (args.length > 1) throw new UsageError("status takes at most one request id");
    const shown = id === undefined ? readRequests(ctx).filter(isOpen) : [readRequest(ctx, id)];
    let waiting = 0;
    for (const r of shown) waiting += show(ctx, r);
    if (id === undefined) backlog(ctx);
    const open = shown.filter(isOpen).length;
    ctx.out(answer(`OK status ${open} open requests, ${waiting} things wait for the person`));
  },
};
