// Every change to Linear: one way to send it, and one small entry per operation that says how to
// send it, how to tell whether it arrived, and what text to remember afterwards.
import type { Ctx } from "../core/context.ts";
import { answer, clean, Failure, Refusal, UsageError } from "../core/output.ts";
import { rememberFetched, rememberRefused, textHash, wasRefused } from "../core/state.ts";
import { allPages, createClient, type LinearClient, LinearError } from "./client.ts";
import * as work from "./gql/work.ts";
import * as gql from "./gql/write.ts";
import { createIds, type Ids } from "./ids.ts";
import { append, type Entry, QUEUE_LOCK, queued, remove, setAttempted } from "./queue.ts";
import { FINISHED_TYPES } from "./roadmap.ts";
import { writableWorkspace } from "./workspace.ts";

export type WriteOp =
  | "issueCreate"
  | "issueUpdate"
  | "commentCreate"
  | "relationCreate"
  | "documentCreate"
  | "documentUpdate"
  | "projectCreate"
  /** Completes a project. Only `project complete` uses it, which never queues it. */
  | "projectUpdate"
  /** Starts a project. Only `project start` uses it, which never queues it. */
  | "projectStart"
  /** A status update on a project. */
  | "projectUpdateCreate"
  | "milestoneCreate";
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
  /** What the text was made from. `file` is the one it was sent from, after a read into it. */
  base?: { kind: "description" | "document"; id: string; hash: string; file?: string };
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
  trashed: boolean | null;
  archivedAt: string | null;
  state: { id: string; name: string };
  assignee: { id: string; displayName: string } | null;
};

type Delivery =
  /** `rejected`: Linear refused a call on the way, so remembered ids may be wrong. */
  | { status: "done"; returned: unknown; rejected: boolean }
  /** Not sent for now; it stays in the queue. */
  | { status: "keep"; maybeWritten: boolean; error: LinearError; rejected?: never }
  /** Nothing was written and nothing more can be sent now. */
  | { status: "stop"; error: LinearError; rejected?: never }
  | { status: "refused"; error: Error; rejected: boolean };

type Operation = {
  /** What Linear holds already, when nothing needs to be sent. */
  check(client: LinearClient, w: Write, maybeWritten: boolean): Promise<object | null>;
  /** The record of a create, looked up by what it was made with. */
  find?(client: LinearClient, w: Write): Promise<object | null>;
  /**
   * After a refused update: the record when all it was to change is there, null when it is not.
   * Throws `NotKnown` when the record shows neither.
   */
  confirm?(client: LinearClient, w: Write): Promise<object | null>;
  /** After "too many requests": wait, look again with `check`, and only then send once more. */
  looksAfterWait?: true;
  /** Reads what is needed first, then gives the one call that writes. */
  prepare(client: LinearClient, w: Write): Promise<() => Promise<object>>;
};

/** Neither that the change is there nor that it is not can be told. */
export class NotKnown extends Failure {
  constructor(w: Pick<Write, "op" | "ref">) {
    super(
      w.op === "documentUpdate"
        ? `it is not known whether ${w.ref} was stored; run "doc get" into a new file and look`
        : `it is not known whether the change to ${w.ref} arrived; look with devflow linear show ${w.ref}`,
    );
  }
}

/** A replacement is refused because the text in Linear is not the one it was made from. */
export class TextChanged extends Refusal {}

/**
 * Keep the hash of a refused text, so that it is known when it comes again. The refusal stands
 * whether or not that works, so nothing here may take its place.
 */
export async function noteRefused(ctx: Ctx, id: string, text: string, from: string): Promise<void> {
  try {
    await ctx.state.lock("fetched", async () => rememberRefused(ctx.state, id, text, from));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    ctx.err(answer(`note: the refused text was not remembered: ${why}`));
  }
}

/** `noteRefused` for a write that was refused, when it replaced a text with that of a file. */
export async function noteRefusedWrite(ctx: Ctx, w: Write, error: Error): Promise<void> {
  const { base } = w;
  if (!(error instanceof TextChanged) || base?.file === undefined) return;
  const text = base.kind === "description" ? w.input.description : w.input.content;
  await noteRefused(ctx, base.id, String(text), base.hash);
}

/** Refuse a text that was refused before and is now sent from a file that holds newer text. */
export function notRefusedBefore(ctx: Ctx, id: string, text: string, from: string): void {
  if (wasRefused(ctx.state, id, text, from)) {
    throw new Refusal(
      "this is the text that was refused before, without the newer text in Linear; redo your change in the file you fetched last",
    );
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]{0,9}-[0-9]{1,9}$/;

/** An issue as a caller names it: "ACME-14", or the UUID of one that has no number yet. */
export function issueRef(text: string | undefined): string {
  if (text !== undefined && UUID.test(text)) return text.toLowerCase();
  if (text !== undefined && IDENTIFIER.test(text)) return text.toUpperCase();
  throw new UsageError(`not an issue id: ${clean(text ?? "(nothing)", 60)}`);
}

export const isUuid = (text: string) => UUID.test(text);

/**
 * The mutations that only add a record. After "too many requests" nothing was written, so one of
 * these may be sent again once the wait that Linear names is over. A blocker is not one: its issue
 * may be archived or deleted during the wait, so `deliver` looks again before it sends it again.
 */
const ONLY_ADDS = new Set([
  gql.ISSUE_CREATE,
  gql.COMMENT_CREATE,
  work.DOCUMENT_CREATE,
  work.PROJECT_CREATE,
  work.PROJECT_UPDATE_CREATE,
  work.MILESTONE_CREATE,
]);

/** A client that can also sit out a wait that Linear names, when it is within `maxWaitSec`. */
type WritingClient = LinearClient & { pause?(sec: number | undefined): Promise<boolean> };

/**
 * The client of every command that writes. It never waits and sends again for a mutation that
 * replaces something: the look and the decision before it are old by the end of the wait.
 */
function writingClient(ctx: Ctx): WritingClient {
  const options = ctx.clientOptions();
  const waits = createClient(options);
  // -1: not after a wait of 0 seconds either.
  const once = createClient({ ...options, maxWaitSec: -1 });
  return {
    query: waits.query,
    mutate: (doc, vars) => (ONLY_ADDS.has(doc) ? waits : once).mutate(doc, vars),
    async pause(sec) {
      if (sec === undefined || sec > options.maxWaitSec) return false;
      await new Promise((resolve) => setTimeout(resolve, sec * 1000));
      return true;
    },
  };
}

export function connect(ctx: Ctx): { client: LinearClient; ids: Ids } {
  const client = writingClient(ctx);
  const { team, workspace } = ctx.config.linear;
  return { client, ids: createIds(client, ctx.state, team, workspace) };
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

/** Before what is never queued: the workspace of the key, live, compared with the settings. */
export async function liveWorkspace(ctx: Ctx, ids: Ids): Promise<string> {
  const { id, urlKey } = await beforeWrite(() => ids.workspace());
  writableWorkspace(urlKey, ctx.config.linear.workspace);
  return id;
}

/**
 * Before a write that may wait. When Linear does not answer, the remembered workspace is compared
 * instead, and `away` says that nothing may be sent.
 */
export async function writeWorkspace(ctx: Ctx, ids: Ids): Promise<{ id: string; away: boolean }> {
  const found = await beforeWrite(async () => {
    try {
      return { ...(await ids.workspace()), away: false };
    } catch (error) {
      const away =
        error instanceof LinearError && ["unreachable", "uncertain"].includes(error.kind);
      const known = away ? ids.rememberedWorkspace() : null;
      if (known === null) throw error;
      return { ...known, away: true };
    }
  });
  writableWorkspace(found.urlKey, ctx.config.linear.workspace);
  return { id: found.id, away: found.away };
}

export async function readIssue(client: LinearClient, ref: string): Promise<LiveIssue> {
  return (await client.query<{ issue: LiveIssue }>(gql.READ_ISSUE, { id: ref })).issue;
}

/** Nothing is changed on, or added to, an issue that is in Linear's trash. */
export function notDeleted(issue: { identifier: string; trashed: boolean | null }): void {
  if (issue.trashed === true) throw new Refusal(`${issue.identifier} is deleted in Linear`);
}

/**
 * `set` changes nothing on an archived issue; the words are those of `claim`. After `notDeleted`:
 * a deleted issue is archived too.
 */
export function notArchived(issue: { identifier: string; archivedAt: string | null }): void {
  if (issue.archivedAt) {
    throw new Refusal(`${issue.identifier} is archived in Linear; restore it there first`);
  }
}

/**
 * One look at a blocker before other changes are made. Only a deleted or archived one stops them
 * here: any other fault is left to the send of the blocker, which answers it.
 */
export async function lookAtBlocker(client: LinearClient, ref: string): Promise<void> {
  const blocker = await readIssue(client, ref).catch(() => null);
  if (blocker === null) return;
  notDeleted(blocker);
  notArchived(blocker);
}

/**
 * One change. Linear's schema lets the record be null with `success` true: the change is made, so
 * it is given as a record with nothing in it, and is never sent again.
 */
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
  return (payload[record] ?? {}) as object;
}

const first = async (client: LinearClient, doc: string, field: string, id: unknown) => {
  const answer = await client.query<Record<string, { nodes: object[] }>>(doc, { id });
  return answer[field]?.nodes[0] ?? null;
};

type Blocker = { id: string; type: string; issue: { id: string; identifier: string } };

/** The relation that is there already, by its own id or by the pair it joins. */
async function findBlocker(client: LinearClient, w: Write): Promise<object | null> {
  const blocker = String(w.input.issueId);
  type Blocked = Pick<LiveIssue, "id" | "identifier" | "trashed" | "archivedAt">;
  let blocked: Blocked | undefined;
  let named: Blocked | undefined;
  const relations = await allPages<Blocker>(async (after) => {
    const found = await client.query<{
      blocker: Blocked;
      issue: Blocked & {
        inverseRelations: {
          nodes: Blocker[];
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      };
    }>(gql.BLOCKERS, { id: w.input.relatedIssueId, blocker, after });
    blocked = found.issue;
    named = found.blocker;
    return found.issue.inverseRelations;
  });
  if (blocked?.id === blocker || blocked?.identifier === blocker) {
    throw new Refusal("an issue cannot block itself");
  }
  // Sent already, by its own id: that stands, whatever became of the issue since.
  const own = relations.find((r) => r.id === w.clientId);
  if (own) return { id: own.id, existing: false };
  notDeleted(blocked as Blocked);
  notArchived(blocked as Blocked);
  notDeleted(named as Blocked);
  notArchived(named as Blocked);
  const pair = relations.find(
    (r) => r.type === "blocks" && (r.issue.id === blocker || r.issue.identifier === blocker),
  );
  return pair ? { id: pair.id, existing: true } : null;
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

/** Every record of a list, for one filter. */
async function listed<N>(
  client: LinearClient,
  doc: string,
  field: string,
  vars: object,
): Promise<N[]> {
  type Page = { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
  return allPages<N>(
    async (after) =>
      (await client.query<Record<string, Page>>(doc, { ...vars, after }))[field] as Page,
  );
}

export type Doc = { id: string; title: string; content: string | null };

/** The documents of exactly this title on one project or issue. */
export async function documentsTitled(
  client: LinearClient,
  parent: { projectId?: unknown; issueId?: unknown },
  title: unknown,
): Promise<Doc[]> {
  const on = parent.projectId
    ? { project: { id: { eq: parent.projectId } } }
    : { issue: { id: { eq: parent.issueId } } };
  const found = await listed<Doc>(client, work.DOCUMENTS, "documents", {
    filter: { ...on, title: { eq: title } },
  });
  return found.filter((d) => d.title === title);
}

/** The same name, however it is capitalised: that is how a name is looked up later. */
const sameName = (a: unknown, b: unknown) =>
  String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export async function projectExists(
  client: LinearClient,
  teamId: unknown,
  name: unknown,
): Promise<boolean> {
  const all = await listed<{ name: string }>(client, work.PROJECT_NAMES, "projects", {
    filter: { accessibleTeams: { some: { id: { eq: teamId } } } },
  });
  return all.some((p) => sameName(p.name, name));
}

export type Milestone = {
  id: string;
  name: string;
  sortOrder: number;
  targetDate: string | null;
};

/** The milestones of a project, in their manual order. */
export async function milestonesOf(client: LinearClient, projectId: unknown): Promise<Milestone[]> {
  const all = await listed<Milestone>(client, work.MILESTONES_OF, "projectMilestones", {
    projectId,
  });
  return all.sort((a, b) => a.sortOrder - b.sortOrder);
}

export const hasName = (items: { name: string }[], name: unknown) =>
  items.some((i) => sameName(i.name, name));

/**
 * The document of this id. Its text counts only when it is the one sent, so that a text that
 * somebody changed in the meantime is never taken as read.
 */
async function findDocument(client: LinearClient, w: Write): Promise<object | null> {
  const found = (await first(client, work.FIND_DOCUMENT, "documents", w.clientId)) as Doc | null;
  if (found === null) return null;
  const same = (found.content ?? "").trim() === String(w.input.content).trim();
  return { id: found.id, content: same ? found.content : null };
}

/** A create that is made with `clientId` and found again by it. */
function create(
  doc: string,
  field: string,
  record: string,
  find: (client: LinearClient, w: Write) => Promise<object | null>,
  /** Why it must not be made any more, by the time it is sent. */
  taken?: (client: LinearClient, w: Write) => Promise<string | null>,
): Operation {
  return {
    async check(client, w, maybeWritten) {
      const there = maybeWritten ? await find(client, w) : null;
      if (there) return there;
      const why = await taken?.(client, w);
      if (why) throw new Refusal(why);
      return null;
    },
    find,
    async prepare(client, w) {
      const input = { ...w.input, id: w.clientId };
      return () => mutate(client, doc, { input }, field, record);
    },
  };
}

const byId = (doc: string, field: string) => (client: LinearClient, w: Write) =>
  first(client, doc, field, w.clientId);

const documentCreate = create(
  work.DOCUMENT_CREATE,
  "documentCreate",
  "document",
  findDocument,
  async (client, w) => {
    const titled = await documentsTitled(client, w.input, w.input.title);
    // The issue last, so that the look at it is the newest.
    const { issueId } = w.input;
    if (typeof issueId === "string") notDeleted(await readIssue(client, issueId));
    return titled.length > 0 ? "a document of this title is there already" : null;
  },
);

const documentUpdate: Operation = {
  async check(client, w, maybeWritten) {
    // One look for the text and the issue, so that nothing comes between it and the send.
    const { document } = await client.query<{
      document: Doc & { issue: Parameters<typeof notDeleted>[0] | null };
    }>(gql.READ_DOCUMENT, { id: w.id });
    const unchanged = textHash(document.content) === w.base?.hash;
    const there = (document.content ?? "").trim() === String(w.input.content).trim();
    if (!unchanged && there && maybeWritten) return document;
    if (document.issue) notDeleted(document.issue);
    // Still the text the change was made from: send it, also when it was sent before.
    if (unchanged || there) return null;
    throw new TextChanged(
      'the document changed in Linear since this file was fetched; run "doc get" into a new file and redo your change there',
    );
  },
  async confirm(client, w) {
    const { document } = await client.query<{ document: Doc }>(work.READ_DOCUMENT, { id: w.id });
    if ((document.content ?? "").trim() === String(w.input.content).trim()) return document;
    if (textHash(document.content) === w.base?.hash) return null;
    throw new NotKnown(w);
  },
  async prepare(client, w) {
    const vars = { id: w.id, input: w.input };
    return () => mutate(client, work.DOCUMENT_UPDATE, vars, "documentUpdate", "document");
  },
};

const projectCreate = create(
  work.PROJECT_CREATE,
  "projectCreate",
  "project",
  byId(work.FIND_PROJECT, "projects"),
  async (client, w) =>
    (await projectExists(client, (w.input.teamIds as string[])[0], w.input.name))
      ? "a project of this name is there already"
      : null,
);

export async function projectStatusType(client: LinearClient, id: unknown): Promise<string> {
  const { project } = await client.query<{ project: { status: { type: string } } }>(
    work.PROJECT_STATUS_OF,
    { id },
  );
  return project.status.type;
}

/** A completed or canceled project stays as it is. */
export function notFinished(ref: string, type: string): void {
  if (type === "completed" || type === "canceled") {
    throw new Refusal(`${ref} is ${type}; a finished project is not started again`);
  }
}

/**
 * A change of a project's status to one of this type, never sent a second time. `before` is the
 * newest look before the send: it refuses, or gives what Linear holds when nothing is to be sent.
 */
function projectChange(
  type: "completed" | "started",
  before: (client: LinearClient, w: Write) => Promise<object | null>,
): Operation {
  const changed = async (client: LinearClient, w: Write): Promise<object | null> =>
    (await projectStatusType(client, w.id)) === type ? { type } : null;
  return {
    async check(client, w, maybeWritten) {
      if (!maybeWritten) return before(client, w);
      // Sent before: one look, never a second send. A person may have set another status since.
      // A look that is refused must not read as a refusal of the change, which may have arrived.
      const there = await changed(client, w).catch(() => {
        throw new NotKnown(w);
      });
      if (there) return there;
      throw new Failure(
        `${w.ref} is not ${type} in Linear, and the change is not sent again; look at the project before you run the command again`,
      );
    },
    confirm: changed,
    async prepare(client, w) {
      const vars = { id: w.id, input: w.input };
      return () => mutate(client, work.PROJECT_UPDATE, vars, "projectUpdate", "project");
    },
  };
}

/** What was decided earlier about the unfinished issues may not hold any more. */
const projectUpdate = projectChange("completed", async (client, w) => {
  const left = await listed(client, work.PROJECT_ISSUES, "issues", {
    filter: { project: { id: { eq: w.id } }, state: { type: { nin: FINISHED_TYPES } } },
  });
  if (left.length > 0) {
    const issues = left.length === 1 ? "1 unfinished issue" : `${left.length} unfinished issues`;
    throw new Refusal(`${w.ref} still has ${issues}; not completed`);
  }
  return null;
});

/** `already`: somebody started it since the command looked, so nothing is sent. */
const projectStart = projectChange("started", async (client, w) => {
  const type = await projectStatusType(client, w.id);
  notFinished(w.ref, type);
  return type === "started" ? { already: true } : null;
});

const projectUpdateCreate = create(
  work.PROJECT_UPDATE_CREATE,
  "projectUpdateCreate",
  "projectUpdate",
  byId(work.FIND_PROJECT_UPDATE, "projectUpdates"),
);

const milestoneNamed = create(
  work.MILESTONE_CREATE,
  "projectMilestoneCreate",
  "projectMilestone",
  byId(work.FIND_MILESTONE, "projectMilestones"),
  async (client, w) =>
    hasName(await milestonesOf(client, w.input.projectId), w.input.name)
      ? "a milestone of this name is there already"
      : null,
);

const milestoneCreate: Operation = {
  ...milestoneNamed,
  /** A new milestone goes last. */
  async prepare(client, w) {
    const last = (await milestonesOf(client, w.input.projectId)).at(-1)?.sortOrder ?? 0;
    return milestoneNamed.prepare(client, { ...w, input: { ...w.input, sortOrder: last + 1 } });
  },
};

type Looked = {
  identifier: string;
  description: string | null;
  state: { id: string };
  assignee: { id: string } | null;
  labels: { nodes: { id: string }[] };
};

/**
 * Whether all that an issue update was to change is there. Null when none of it is known to be;
 * `NotKnown` when the text is there and the rest is not, or the text is another one by now.
 */
async function confirmIssue(client: LinearClient, w: Write): Promise<object | null> {
  const { issue } = await client.query<{ issue: Looked }>(gql.LOOK_ISSUE, { id: w.id });
  const { stateId, addedLabelIds, removedLabelIds, assigneeId, description } = w.input;
  if (
    description !== undefined &&
    (issue.description ?? "").trim() !== String(description).trim()
  ) {
    if (textHash(issue.description) === w.base?.hash) return null;
    throw new NotKnown(w);
  }
  const has = new Set(issue.labels.nodes.map((l) => l.id));
  const there =
    (stateId === undefined || issue.state.id === stateId) &&
    ((addedLabelIds ?? []) as string[]).every((id) => has.has(id)) &&
    !((removedLabelIds ?? []) as string[]).some((id) => has.has(id)) &&
    (assigneeId === undefined || (issue.assignee?.id ?? null) === assigneeId);
  if (there) return issue;
  if (description !== undefined) throw new NotKnown(w);
  return null;
}

/** The look after a refused update. When it cannot be made, nothing is known. */
async function confirmed(
  operation: Operation,
  client: LinearClient,
  w: Write,
  maybeWritten: boolean,
): Promise<object | null> {
  try {
    return (await operation.confirm?.(client, w)) ?? null;
  } catch (error) {
    if (!(error instanceof LinearError)) throw error;
    // Sent before and Linear is away: the write waits, as a create does.
    if (maybeWritten && error.kind !== "rejected" && error.kind !== "forbidden") throw error;
    throw new NotKnown(w);
  }
}

const OPERATIONS: Record<WriteOp, Operation> = {
  documentCreate,
  documentUpdate,
  projectCreate,
  projectUpdate,
  projectStart,
  projectUpdateCreate,
  milestoneCreate,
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
      return async () => {
        const made = await mutate(client, gql.ISSUE_CREATE, { input }, "issueCreate", "issue");
        if ("identifier" in made) return made;
        // Without the record, one look by the id gives the number. The issue is made either way.
        return (await findIssue(client, w).catch(() => null)) ?? made;
      };
    },
  },
  issueUpdate: {
    confirm: confirmIssue,
    async check(client, w, maybeWritten) {
      if (w.base === undefined) return null;
      const remote = await readIssue(client, w.id as string);
      const unchanged = textHash(remote.description) === w.base.hash;
      const there = (remote.description ?? "").trim() === String(w.input.description).trim();
      if (!unchanged && there && maybeWritten) return remote;
      notDeleted(remote);
      notArchived(remote);
      // Still the text the change was made from: send it, also when it was sent before.
      if (unchanged || there) return null;
      const again = `run "show ${remote.identifier} body" again`;
      // A section was not sent from a fetched file, so there is no change to redo in one.
      throw new TextChanged(
        (w as Change).appended
          ? `the description changed in Linear; ${again}`
          : `the description changed in Linear since this file was fetched; ${again} and redo your change in the new file`,
      );
    },
    async prepare(client, w) {
      const vars = { id: w.id, input: w.input };
      return () => mutate(client, gql.ISSUE_UPDATE, vars, "issueUpdate", "issue");
    },
  },
  commentCreate: {
    async check(client, w, maybeWritten) {
      const posted = maybeWritten ? await findComment(client, w) : null;
      if (posted) return posted;
      notDeleted(await readIssue(client, String(w.input.issueId)));
      return null;
    },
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
    looksAfterWait: true,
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

/** What a person may change by hand in the meantime, so it is changed at once or not at all. */
const NEVER_LATE = ["stateId", "addedLabelIds", "removedLabelIds", "assigneeId"];

function neverLate(w: Write): void {
  if (w.op === "issueUpdate" && NEVER_LATE.some((field) => field in w.input)) {
    throw new Failure(
      "status and label changes are not sent later; look at the issue and make the change again",
    );
  }
}

/** Whether the change carries ids that were looked up by name and remembered. */
export function usesRememberedIds(w: { op?: WriteOp; input: Record<string, unknown> }): boolean {
  return (
    w.op === "issueCreate" ||
    ["stateId", "addedLabelIds", "removedLabelIds", "statusId", "teamIds", "projectId"].some(
      (field) => field in w.input,
    )
  );
}

/** Send one write and see to it that it is there once. Never throws. */
export async function deliver(client: WritingClient, w: Entry): Promise<Delivery> {
  let maybeWritten = w.attempted;
  let rejected = false;
  let waited = false;
  const done = (returned: object): Delivery => ({ status: "done", returned, rejected });
  try {
    neverLate(w);
    const operation = OPERATIONS[w.op];
    for (let sends = 0; ; ) {
      const there = await operation.check(client, w, maybeWritten);
      if (there) return done(there);
      const send = await operation.prepare(client, w);
      try {
        return done(await send());
      } catch (error) {
        if (!(error instanceof LinearError)) throw error;
        // Nothing was written by this send.
        if (error.kind === "rate_limited" && operation.looksAfterWait && !waited) {
          waited = (await client.pause?.(error.retryAfterSec)) === true;
          if (waited) continue;
        }
        if (error.kind === "uncertain") {
          maybeWritten = true;
          // Once more, after the same look as before.
          if (sends++ === 0) continue;
        }
        // Linear may answer in part, or refuse an id it has seen: the record may be there.
        rejected ||= error.kind === "rejected";
        if (error.kind === "rejected" && operation.confirm) {
          const there = await confirmed(operation, client, w, maybeWritten);
          if (there) return done(there);
        }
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
      const why = error instanceof Error ? error : new Error("unknown");
      return { status: "refused", error: why, rejected };
    }
    if (error.kind === "unreachable" || error.kind === "uncertain") {
      return { status: "keep", maybeWritten, error };
    }
    if (error.kind === "rate_limited" || error.kind === "auth") {
      return maybeWritten ? { status: "keep", maybeWritten, error } : { status: "stop", error };
    }
    return { status: "refused", error, rejected: rejected || error.kind === "rejected" };
  }
}

/**
 * After a text was replaced: what Linear holds now is what the file it was sent from stands for.
 * Not after a text was added to one, which the caller may never have seen. The write is done by
 * now, so nothing here may make it fail.
 */
export async function recordText(
  ctx: Ctx,
  w: { base?: Write["base"]; appended?: true },
  returned: unknown,
): Promise<void> {
  const { base } = w;
  const file = base?.file;
  if (base === undefined || file === undefined || w.appended) return;
  try {
    const text = returned as { description?: unknown; content?: unknown };
    const value = base.kind === "description" ? text.description : text.content;
    // None came back, so nothing is known about what Linear holds.
    if (typeof value !== "string") return;
    await ctx.state.lock("fetched", async () => rememberFetched(ctx.state, file, base.id, value));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    ctx.err(
      answer(`note: stored, but not recorded; fetch into a new file before you change it: ${why}`),
    );
  }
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
  neverLate(w);
  const { id: workspace, away } = await writeWorkspace(ctx, ids);
  return ctx.state.lock(QUEUE_LOCK, async (): Promise<Sent> => {
    const waiting = queued(ctx.state).some((e) => e.workspace === workspace);
    // Stored before it is sent, so a process that stops loses nothing. Nothing leaves before the
    // workspace is known.
    const send = !waiting && !away;
    const entry: Entry = { ...w, entry: ctx.newId(), workspace, attempted: send };
    append(ctx.state, entry);
    if (!send) return { status: "queued" };
    const result = await deliver(client, { ...entry, attempted: false });
    if (result.status === "keep") {
      setAttempted(ctx.state, entry, result.maybeWritten);
      return { status: "queued" };
    }
    remove(ctx.state, entry);
    if (result.rejected && usesRememberedIds(w)) ids.forget();
    if (result.status !== "done") {
      await noteRefusedWrite(ctx, w, result.error);
      throw result.error;
    }
    await recordText(ctx, w, result.returned);
    const made = (result.returned as { identifier?: string }).identifier;
    return { status: "done", ref: made ?? w.ref, returned: result.returned };
  });
}

/**
 * An update that is never queued: one that changes the status, a label or the assignee. `build`
 * reads what it needs just before; if Linear is away or older writes wait, nothing is sent or
 * stored. An empty input means that nothing is left to change.
 */
export async function updateNow(
  ctx: Ctx,
  client: LinearClient,
  ids: Ids,
  build: () => Promise<Pick<Change, "ref" | "input" | "base" | "appended"> & { id: string }>,
): Promise<{ identifier: string }> {
  return ctx.state.lock(QUEUE_LOCK, async () => {
    const workspace = await liveWorkspace(ctx, ids);
    if (queued(ctx.state).some((e) => e.workspace === workspace)) {
      throw new Failure("older changes are still waiting to be sent; nothing was changed");
    }
    const { ref, id, input, base, appended } = await beforeWrite(build);
    if (Object.keys(input).length === 0) return { identifier: ref };
    try {
      const issue = (await mutate(
        client,
        gql.ISSUE_UPDATE,
        { id, input },
        "issueUpdate",
        "issue",
      )) as { identifier?: string };
      await recordText(ctx, { base, appended }, issue);
      return { identifier: issue.identifier ?? ref };
    } catch (error) {
      if (!(error instanceof LinearError)) throw error;
      // Refused, or the answer was lost: one look says what is true. It is never sent again.
      if (error.kind === "rejected" || error.kind === "uncertain") {
        if (error.kind === "rejected" && usesRememberedIds({ input })) ids.forget();
        const w: Write = { op: "issueUpdate", ref, what: "change", id, input, base };
        const there = await confirmed(OPERATIONS.issueUpdate, client, w, false);
        if (there) {
          await recordText(ctx, { base, appended }, there);
          return there as { identifier: string };
        }
      }
      if (error.kind === "uncertain") {
        throw new Failure(
          `the change to ${ref} did not arrive; look with devflow linear show ${ref} before you repeat it`,
        );
      }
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
