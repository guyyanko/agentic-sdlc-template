// Every change to Linear: one way to send it, and one small entry per operation that says how to
// send it, how to tell whether it arrived, and what text to remember afterwards.
import type { Ctx } from "../core/context.ts";
import { clean, Failure, Refusal, UsageError } from "../core/output.ts";
import { rememberFetched, textHash } from "../core/state.ts";
import { allPages, createClient, type LinearClient, LinearError } from "./client.ts";
import * as gql from "./gql/write.ts";
import { createIds, type Ids } from "./ids.ts";
import { append, type Entry, QUEUE_LOCK, queued, remove, setAttempted } from "./queue.ts";

export type WriteOp = "issueCreate" | "issueUpdate" | "commentCreate" | "relationCreate";
export type Write = {
  op: WriteOp;
  /** What the answer names: an issue identifier or a UUID. */
  ref: string;
  /** What the change is, for a line about an entry that waits. */
  what: string;
  input: Record<string, unknown>;
  /** The record an update changes. */
  id?: string;
  /** The id a create chooses, so that it can be found again. */
  clientId?: string;
  base?: { kind: "description" | "document"; id: string; hash: string };
};
/**
 * A write as `sendWrite` takes it. `appended` marks a text added after one the caller has not
 * read, so what Linear then holds does not count as read.
 */
export type Change = Write & { appended?: true };
export type Sent = { status: "done"; ref: string; returned: unknown } | { status: "queued" };

export type LiveIssue = {
  id: string;
  identifier: string;
  description: string | null;
  assignee: { id: string; displayName: string } | null;
};

type Delivery =
  | { status: "done"; returned: unknown }
  /** Not sent for now; it stays in the queue. */
  | { status: "keep"; maybeWritten: boolean; error: LinearError }
  /** Nothing was written and nothing more can be sent now. */
  | { status: "stop"; error: LinearError }
  | { status: "refused"; error: Error };

type Operation = {
  /** What Linear holds already, when nothing needs to be sent. */
  check(client: LinearClient, w: Write, maybeWritten: boolean): Promise<object | null>;
  /** The record of a create, looked up by what it was made with. */
  find?(client: LinearClient, w: Write): Promise<object | null>;
  /** Reads what is needed first, then gives the one call that writes. */
  prepare(client: LinearClient, w: Write): Promise<() => Promise<object>>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]{0,9}-[0-9]{1,9}$/;

/** An issue as a caller names it: "ACME-14", or the UUID of one that has no number yet. */
export function issueRef(text: string | undefined): string {
  if (text !== undefined && UUID.test(text)) return text.toLowerCase();
  if (text !== undefined && IDENTIFIER.test(text)) return text.toUpperCase();
  throw new UsageError(`not an issue id: ${clean(text ?? "(nothing)", 60)}`);
}

export const isUuid = (text: string) => UUID.test(text);

export function connect(ctx: Ctx): { client: LinearClient; ids: Ids } {
  const client = createClient(ctx.clientOptions());
  return { client, ids: createIds(client, ctx.state, ctx.config.linear.team) };
}

/** For the reads before a write: a Linear that is away means that nothing was stored. */
export async function beforeWrite<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (
      error instanceof LinearError &&
      ["unreachable", "uncertain", "rate_limited"].includes(error.kind)
    ) {
      throw new Failure(`nothing was queued or changed: ${error.message}`);
    }
    throw error;
  }
}

export async function readIssue(client: LinearClient, ref: string): Promise<LiveIssue> {
  return (await client.query<{ issue: LiveIssue }>(gql.READ_ISSUE, { id: ref })).issue;
}

async function mutate(
  client: LinearClient,
  doc: string,
  vars: object,
  field: string,
  record: string,
): Promise<object> {
  const answer = await client.mutate<Record<string, Record<string, unknown>>>(doc, vars);
  const payload = answer[field];
  if (payload?.success !== true) throw new LinearError("rejected", "Linear did not do it");
  return payload[record] as object;
}

const first = async (client: LinearClient, doc: string, field: string, id: unknown) => {
  const answer = await client.query<Record<string, { nodes: object[] }>>(doc, { id });
  return answer[field]?.nodes[0] ?? null;
};

type Blocker = { id: string; type: string; issue: { id: string; identifier: string } };

/** The relation that is there already, by its own id or by the pair it joins. */
async function findBlocker(client: LinearClient, w: Write): Promise<object | null> {
  const blocker = String(w.input.issueId);
  let blocked: { id: string; identifier: string } | undefined;
  const relations = await allPages<Blocker>(async (after) => {
    const { issue } = await client.query<{
      issue: {
        id: string;
        identifier: string;
        inverseRelations: {
          nodes: Blocker[];
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      };
    }>(gql.BLOCKERS, { id: w.input.relatedIssueId, after });
    blocked = issue;
    return issue.inverseRelations;
  });
  if (blocked?.id === blocker || blocked?.identifier === blocker) {
    throw new Refusal("an issue cannot block itself");
  }
  const found = relations.find(
    (r) =>
      r.id === w.clientId ||
      (r.type === "blocks" && (r.issue.id === blocker || r.issue.identifier === blocker)),
  );
  return found ? { id: found.id, existing: found.id !== w.clientId } : null;
}

const findIssue = (client: LinearClient, w: Write) =>
  first(client, gql.FIND_ISSUE, "issues", w.clientId);
const findComment = async (client: LinearClient, w: Write) => {
  const found = (await first(client, gql.FIND_COMMENT, "comments", w.clientId)) as {
    issue: { identifier: string } | null;
  } | null;
  return found && { ...found, identifier: found.issue?.identifier };
};

/** A new issue goes last: above the highest manual position of the team's issues. */
async function nextOrder(client: LinearClient, teamId: unknown): Promise<number> {
  const { issues } = await client.query<{ issues: { nodes: { sortOrder: number }[] } }>(
    gql.TOP_ORDER,
    { teamId },
  );
  return (issues.nodes[0]?.sortOrder ?? 0) + 1;
}

const OPERATIONS: Record<WriteOp, Operation> = {
  issueCreate: {
    check: async (client, w, maybeWritten) => (maybeWritten ? findIssue(client, w) : null),
    find: findIssue,
    async prepare(client, w) {
      const parent = w.input.parentId;
      const input = {
        ...w.input,
        ...(typeof parent === "string" && !UUID.test(parent)
          ? { parentId: (await readIssue(client, parent)).id }
          : {}),
        id: w.clientId,
        sortOrder: await nextOrder(client, w.input.teamId),
        preserveSortOrderOnCreate: true,
      };
      return () => mutate(client, gql.ISSUE_CREATE, { input }, "issueCreate", "issue");
    },
  },
  issueUpdate: {
    async check(client, w, maybeWritten) {
      if (w.base === undefined) return null;
      const remote = await readIssue(client, w.id as string);
      // Still the text the change was made from: send it, also when it was sent before.
      if (textHash(remote.description) === w.base.hash) return null;
      const ours = String(w.input.description).trim();
      if ((remote.description ?? "").trim() === ours) return maybeWritten ? remote : null;
      throw new Refusal(
        `the description changed in Linear; run "show ${remote.identifier} body" again`,
      );
    },
    async prepare(client, w) {
      const vars = { id: w.id, input: w.input };
      return () => mutate(client, gql.ISSUE_UPDATE, vars, "issueUpdate", "issue");
    },
  },
  commentCreate: {
    check: async (client, w, maybeWritten) => (maybeWritten ? findComment(client, w) : null),
    find: findComment,
    async prepare(client, w) {
      const input = { ...w.input, id: w.clientId };
      return async () => {
        const made = (await mutate(
          client,
          gql.COMMENT_CREATE,
          { input },
          "commentCreate",
          "comment",
        )) as { issue: { identifier: string } | null };
        return { ...made, identifier: made.issue?.identifier };
      };
    },
  },
  relationCreate: {
    // Always: a blocker that is there is not set a second time.
    check: findBlocker,
    find: findBlocker,
    async prepare(client, w) {
      const input = { ...w.input, id: w.clientId };
      return () =>
        mutate(client, gql.RELATION_CREATE, { input }, "issueRelationCreate", "issueRelation");
    },
  },
};

/** An assignee is only ever changed at once, after a live look at who has the issue. */
function noAssignee(w: Write): void {
  if ("assigneeId" in w.input) throw new Failure("an assignee change is never queued");
}

/** Whether the change carries ids that were looked up by name and remembered. */
export function usesRememberedIds(w: { op?: WriteOp; input: Record<string, unknown> }): boolean {
  return (
    w.op === "issueCreate" ||
    ["stateId", "addedLabelIds", "removedLabelIds"].some((field) => field in w.input)
  );
}

/** Send one write and see to it that it is there once. Never throws. */
export async function deliver(client: LinearClient, w: Entry): Promise<Delivery> {
  let maybeWritten = w.attempted;
  const done = (returned: object): Delivery => ({ status: "done", returned });
  try {
    noAssignee(w);
    const operation = OPERATIONS[w.op];
    for (let sends = 0; ; ) {
      const there = await operation.check(client, w, maybeWritten);
      if (there) return done(there);
      const send = await operation.prepare(client, w);
      try {
        return done(await send());
      } catch (error) {
        if (!(error instanceof LinearError)) throw error;
        if (error.kind === "uncertain") {
          maybeWritten = true;
          // Once more, after the same look as before.
          if (sends++ === 0) continue;
        }
        // Linear may answer in part, or refuse an id it has seen: the record may be there.
        if (error.kind === "rejected" && operation.find) {
          const found = await operation.find(client, w).catch((failed: unknown) => {
            // Nothing was sent before and the look-up fails too: the refusal stands.
            if (maybeWritten) throw failed;
            return null;
          });
          if (found) return done(found);
        }
        throw error;
      }
    }
  } catch (error) {
    if (!(error instanceof LinearError)) {
      return { status: "refused", error: error instanceof Error ? error : new Error("unknown") };
    }
    if (error.kind === "unreachable" || error.kind === "uncertain") {
      return { status: "keep", maybeWritten, error };
    }
    if (error.kind === "rate_limited" || error.kind === "auth") {
      return maybeWritten ? { status: "keep", maybeWritten, error } : { status: "stop", error };
    }
    return { status: "refused", error };
  }
}

/**
 * After a text was replaced: what Linear holds now is what the caller has read. Not after a text
 * was added to one, which the caller may never have seen.
 */
export async function recordText(
  ctx: Ctx,
  w: { base?: Write["base"]; appended?: true },
  returned: unknown,
): Promise<void> {
  const base = w.base;
  if (base === undefined || w.appended) return;
  const text = (returned as { description?: string | null; content?: string | null }) ?? {};
  const value = base.kind === "description" ? text.description : text.content;
  await ctx.state.lock("fetched", async () => rememberFetched(ctx.state, base.id, value ?? null));
}

/**
 * Store the write, send it and take it out again. When Linear cannot be reached, or older writes
 * still wait, it stays in the queue.
 */
export async function sendWrite(
  ctx: Ctx,
  client: LinearClient,
  ids: Ids,
  w: Change,
): Promise<Sent> {
  noAssignee(w);
  const workspace = (await beforeWrite(() => ids.workspace())).id;
  return ctx.state.lock(QUEUE_LOCK, async (): Promise<Sent> => {
    const waiting = queued(ctx.state).some((e) => e.workspace === workspace);
    // Stored before it is sent, so a process that stops loses nothing.
    const entry: Entry = { ...w, entry: ctx.newId(), workspace, attempted: !waiting };
    append(ctx.state, entry);
    if (waiting) return { status: "queued" };
    const result = await deliver(client, { ...entry, attempted: false });
    if (result.status === "keep") {
      setAttempted(ctx.state, entry, result.maybeWritten);
      return { status: "queued" };
    }
    remove(ctx.state, entry);
    if (result.status !== "done") {
      const { error } = result;
      if (error instanceof LinearError && error.kind === "rejected" && usesRememberedIds(w)) {
        ids.forget();
      }
      throw error;
    }
    await recordText(ctx, w, result.returned);
    const made = (result.returned as { identifier?: string }).identifier;
    return { status: "done", ref: made ?? w.ref, returned: result.returned };
  });
}

/**
 * An update that is never queued: one that changes the assignee. `build` reads what it needs
 * just before; if Linear is away or older writes wait, nothing is sent or stored.
 */
export async function updateNow(
  ctx: Ctx,
  client: LinearClient,
  ids: Ids,
  build: () => Promise<Pick<Change, "input" | "base" | "appended"> & { id: string }>,
): Promise<{ identifier: string }> {
  return ctx.state.lock(QUEUE_LOCK, async () => {
    const workspace = (await beforeWrite(() => ids.workspace())).id;
    if (queued(ctx.state).some((e) => e.workspace === workspace)) {
      throw new Failure("older changes are still waiting to be sent; nothing was changed");
    }
    const { id, input, base, appended } = await beforeWrite(build);
    try {
      const issue = (await mutate(
        client,
        gql.ISSUE_UPDATE,
        { id, input },
        "issueUpdate",
        "issue",
      )) as { identifier: string };
      await recordText(ctx, { base, appended }, issue);
      return issue;
    } catch (error) {
      if (!(error instanceof LinearError)) throw error;
      if (error.kind === "rejected" && usesRememberedIds({ input })) ids.forget();
      if (error.kind === "unreachable") {
        throw new Failure(`nothing was queued or changed: ${error.message}`);
      }
      throw error;
    }
  });
}

/** The answer for a change that waits. */
export const QUEUED =
  "queued: Linear cannot be reached; the next devflow command that reaches it sends this";
