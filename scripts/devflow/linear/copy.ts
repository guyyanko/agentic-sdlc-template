// The local copy of the team's issues, in the state file "issues". It is for `find`, and for
// `show` when Linear cannot be reached. It never holds comments or relations.
import type { Ctx } from "../core/context.ts";
import type { LinearClient } from "./client.ts";
import { type Issue, readIssues } from "./read.ts";

export type Copy = {
  workspace: string;
  team: string;
  /** When it was last refreshed, and last read whole: this computer's clock. */
  readAt: string;
  fullAt: string;
  /** The newest `updatedAt` seen: Linear's clock. */
  mark: string | null;
  issues: Record<string, Issue>;
};

/** The copy as it is, without asking Linear. Null when there is none for this team. */
export function readCopy(ctx: Ctx): Copy | null {
  const copy = ctx.state.read<Copy>("issues");
  return copy?.team === ctx.config.linear.team ? copy : null;
}

const newer = (mark: string | null, time: string) =>
  mark === null || Date.parse(time) > Date.parse(mark) ? time : mark;

/** Changed or archived since `mark`: deleting and archiving do not move `updatedAt`. */
const changedSince = (mark: string) => ({
  or: [{ updatedAt: { gte: mark } }, { archivedAt: { gte: mark } }],
});

/**
 * Read what changed since the mark, or everything: on first use, after
 * `limits.fullRefreshHours`, and when the team or the workspace changed. Nothing is written,
 * and the mark does not move, unless every page arrived.
 */
export function refreshCopy(ctx: Ctx, client: LinearClient): Promise<Copy> {
  return ctx.state.lock("issues", async () => {
    const old = readCopy(ctx);
    const now = ctx.now();
    const age = old === null ? 0 : now.getTime() - Date.parse(old.fullAt);
    const stale = !(age >= 0 && age < ctx.config.limits.fullRefreshHours * 3_600_000);
    let since = old === null || stale ? null : old.mark;
    const read = () =>
      readIssues(ctx, client, since === null ? {} : changedSince(since), {
        includeArchived: true,
        orderBy: "updatedAt",
      });
    let found = await read();
    if (since !== null && found.workspace !== old?.workspace) {
      since = null;
      found = await read();
    }
    const kept = since === null ? null : old;
    const issues = { ...kept?.issues };
    let mark = kept?.mark ?? null;
    for (const issue of found.issues) {
      issues[issue.id] = issue;
      mark = newer(mark, issue.updatedAt);
    }
    const copy: Copy = {
      workspace: found.workspace,
      team: ctx.config.linear.team,
      readAt: now.toISOString(),
      fullAt: kept?.fullAt ?? now.toISOString(),
      mark,
      issues,
    };
    ctx.state.write("issues", copy);
    return copy;
  });
}
