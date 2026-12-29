// `devflow linear find`: search the local copy, after refreshing it.
import type { Command, Ctx } from "../../core/context.ts";
import { knownKeys } from "../../core/key.ts";
import { answer, UsageError } from "../../core/output.ts";
import { LinearError } from "../client.ts";
import { type Copy, readCopy, refreshCopy } from "../copy.ts";
import { boardLine, boardOrder, clientFor, type Issue, labelNames, printList } from "../read.ts";

/** Every word must be somewhere; issues with every word in the title come first. */
function search(issues: Issue[], words: string[]): Issue[] {
  const holds = (text: string) => {
    const lower = text.toLowerCase();
    return words.every((word) => lower.includes(word));
  };
  const inTitle = (issue: Issue) => Number(holds(issue.title));
  return issues
    .filter((i) => i.archivedAt === null && !i.trashed)
    .filter((i) => holds([i.identifier, i.title, i.description ?? "", labelNames(i)].join("\n")))
    .sort((a, b) => inTitle(b) - inTitle(a) || boardOrder(a, b));
}

async function run(ctx: Ctx, args: string[]): Promise<void> {
  const words = args.join(" ").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) throw new UsageError("find needs at least one word");
  const client = clientFor(ctx);
  let copy: Copy;
  try {
    copy = await refreshCopy(ctx, client);
  } catch (e) {
    const old = e instanceof LinearError ? readCopy(ctx) : null;
    if (old === null) throw e;
    ctx.out(answer(`could not refresh; copy of ${old.readAt}`));
    copy = old;
  }
  const found = search(Object.values(copy.issues), words);
  if (found.length === 0) ctx.out("no issue matches");
  else {
    const keys = knownKeys(ctx.env, ctx.cwd);
    printList(
      ctx,
      found.map((issue) => boardLine(issue, keys)),
    );
  }
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  find WORDS                    search the local copy
  Every word must be in the identifier, title, description or labels.
  example: devflow linear find login error`,
  run,
};
