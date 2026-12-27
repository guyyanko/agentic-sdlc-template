// `devflow linear board`: one line per unfinished issue, live.
import type { Command, Ctx } from "../../core/context.ts";
import { Refusal, UsageError } from "../../core/output.ts";
import {
  boardLine,
  boardOrder,
  clientFor,
  labelIds,
  printList,
  readIssues,
  unfinished,
} from "../read.ts";

const NOTHING = {
  all: "no unfinished issues",
  mine: "no unfinished issues are assigned to you",
  inflight: "no issues are in progress",
  needs: "no issues need you",
};
type View = keyof typeof NOTHING;

async function run(ctx: Ctx, args: string[]): Promise<void> {
  const view = (args[0] ?? "all") as View;
  if (args.length > 1 || (args.length === 1 && !["mine", "inflight", "needs"].includes(view))) {
    throw new UsageError("board takes one of mine, inflight or needs, or nothing");
  }
  const { me } = view === "mine" ? ctx.settings : { me: [] };
  if (view === "mine" && me.length === 0) {
    throw new Refusal('"me" is empty, so no issue is yours yet; run devflow check');
  }
  const client = clientFor(ctx);
  let filter: object = unfinished;
  if (view === "mine") filter = { ...unfinished, assignee: { id: { in: me } } };
  if (view === "inflight") filter = { state: { type: { eq: "started" } } };
  if (view === "needs") {
    const needsYou = await labelIds(client, ctx.config.linear.labels.types.needsYou);
    filter = { ...unfinished, labels: { some: { id: { in: needsYou } } } };
  }
  const { issues } = await readIssues(ctx, client, filter);
  if (issues.length === 0) ctx.out(NOTHING[view]);
  else printList(ctx, issues.sort(boardOrder).map(boardLine));
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  board [mine|inflight|needs]   one line per issue
  mine: assigned to you. inflight: in progress. needs: waiting for you.
  example: devflow linear board mine`,
  run,
};
