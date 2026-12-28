// Reads the request folders that scripts/team/request.sh and the coordinator keep.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../core/context.ts";
import { clean, Failure, Refusal, UsageError } from "../core/output.ts";
import { gitRead } from "./run.ts";

const ID = /^[0-9]{8}-[a-z0-9][a-z0-9-]{1,40}$/;
const CLOSED = new Set(["done", "cancelled", "handed_over"]);

export type Request = {
  id: string;
  dir: string;
  kind: string;
  size: string;
  status: string;
  branch: string;
  pr: string;
  issue: string | null;
};
export type Row = { task: string; title: string; status: string; branch: string };

const requestsDir = (ctx: Ctx) => join(ctx.root, ".build", "requests");

/** The text of a file, or null when it is not there. */
export function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

const linesOf = (path: string) => (readText(path) ?? "").split(/\r?\n/);

function load(ctx: Ctx, id: string): Request | null {
  const dir = join(requestsDir(ctx), id);
  const text = readText(join(dir, "meta"));
  if (text === null) return null;
  const meta = new Map<string, string>();
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) meta.set(line.slice(0, at), line.slice(at + 1));
  }
  const issue = linesOf(join(dir, "issue"))[0]?.trim() || null;
  const of = (key: string) => meta.get(key) ?? "";
  return {
    id,
    dir,
    kind: of("kind"),
    size: of("size"),
    status: of("status"),
    branch: of("branch"),
    pr: of("pr"),
    issue,
  };
}

/** By id; a folder without `meta` is none. */
export function readRequests(ctx: Ctx): Request[] {
  let names: string[];
  try {
    names = readdirSync(requestsDir(ctx));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((name) => ID.test(name))
    .sort()
    .flatMap((name) => load(ctx, name) ?? []);
}

export function readRequest(ctx: Ctx, id: string | undefined): Request {
  // Checked before it is part of a path.
  if (id === undefined || !ID.test(id)) {
    throw new UsageError("a request id is a date and a slug, such as 20260105-sign-in");
  }
  const request = load(ctx, id);
  if (request === null) throw new Refusal(`no request ${id} in this checkout`);
  return request;
}

export const isOpen = (r: Request): boolean => !CLOSED.has(r.status);

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

/** The task table of board.md: the first one whose first column is "Task". */
export function boardRows(r: Request): Row[] {
  const lines = linesOf(join(r.dir, "board.md")).map((line) => line.trim());
  const head = lines.findIndex((line) => /^\|\s*Task\s*\|/.test(line));
  if (head < 0) return [];
  const names = cells(lines[head] as string);
  const rows: Row[] = [];
  for (const line of lines.slice(head + 1)) {
    if (!line.startsWith("|")) break;
    if (/^[|\s:-]+$/.test(line)) continue;
    const found = cells(line);
    const column = (name: string) => found[names.indexOf(name)] ?? "";
    rows.push({
      task: column("Task"),
      title: column("Title"),
      status: column("Status"),
      branch: column("Branch"),
    });
  }
  return rows;
}

/** The text of each unticked item of needs-user.md. */
export function openItems(r: Request): string[] {
  return linesOf(join(r.dir, "needs-user.md")).flatMap((line) => {
    const item = /^\s*- \[ \](?:\s+(.*))?$/.exec(line);
    return item === null ? [] : [item[1]?.trim() ?? ""];
  });
}

/** What stops a new request in this checkout; empty when nothing does. */
export async function checkoutProblems(ctx: Ctx): Promise<string[]> {
  const status = await gitRead(ctx, "status", "--porcelain");
  if (status.code !== 0) {
    throw new Failure(`git status failed: ${clean(status.err.trim(), 120)}`);
  }
  const problems = status.out.trim() === "" ? [] : ["there is uncommitted work"];
  // Empty, with exit code 1, when no branch is checked out.
  const branch = (await gitRead(ctx, "symbolic-ref", "-q", "HEAD")).out.trim();
  for (const r of readRequests(ctx)) {
    if (isOpen(r) && branch === `refs/heads/${r.branch}`) {
      problems.push(
        `${r.id} is open in this checkout; resume it, or use its own session: claude --worktree <name>`,
      );
    }
  }
  return problems;
}
