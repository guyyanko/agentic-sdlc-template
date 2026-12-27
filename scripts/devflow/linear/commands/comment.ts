import type { Command } from "../../core/context.ts";
import { readInput } from "../../core/files.ts";
import { ok, UsageError } from "../../core/output.ts";
import { connect, issueRef, QUEUED, sendWrite } from "../write.ts";

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  comment ID FILE               post the text of FILE as a comment on the issue
  Example: comment ACME-14 notes.md`,
  async run(ctx, args) {
    const [id, file, ...more] = args;
    if (file === undefined || more.length > 0) throw new UsageError("comment takes ID and FILE");
    const ref = issueRef(id);
    const body = readInput(ctx, file);
    const { client, ids } = connect(ctx);
    const sent = await sendWrite(ctx, client, ids, {
      op: "commentCreate",
      ref,
      what: "comment",
      input: { issueId: ref, body },
      clientId: ctx.newId(),
    });
    if (sent.status === "queued") return ok(ctx, ref, QUEUED);
    ok(ctx, sent.ref, `commented (${Array.from(body).length} characters)`);
  },
};
