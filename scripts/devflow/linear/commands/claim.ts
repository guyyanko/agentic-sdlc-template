// `devflow linear claim`: take an issue without stepping on somebody else. Always live, never
// queued: one look, one update, one look back.
import type { Command, Ctx } from "../../core/context.ts";
import { clean, Failure, ok, Refusal, SetupRefusal, UsageError } from "../../core/output.ts";
import { allPages, type LinearClient, LinearError } from "../client.ts";
import * as gql from "../gql/work.ts";
import type { Ids } from "../ids.ts";
import { QUEUE_LOCK, queued } from "../queue.ts";
import { readBlockers } from "../read.ts";
import { FINISHED_TYPES, type Label, labelIs } from "../roadmap.ts";
import { beforeWrite, connect, issueRef, liveWorkspace } from "../write.ts";

type Who = { id: string; displayName: string } | null;
type LabelNode = { id: string; name: string; parent: { name: string } | null };
type Found = {
  id: string;
  identifier: string;
  state: { name: string; type: string };
  assignee: Who;
  trashed: boolean | null;
  archivedAt: string | null;
  labels: { nodes: LabelNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
};
type Confirmed = { assignee: Who; state: { id: string }; labels: { nodes: { id: string }[] } };
type Asked = {
  ref: string;
  kind: string;
  size: string | undefined;
  areas: string[];
  again: boolean;
};

const OPTIONS = ["--kind", "--size", "--area"];

/** The name in Linear for a word of the settings. */
function named(flag: string, word: string, words: Record<string, string>): string {
  if (!Object.hasOwn(words, word)) {
    const allowed = Object.keys(words).join(", ") || "(none set)";
    throw new UsageError(`${flag} ${clean(word, 40)} is unknown; allowed: ${allowed}`);
  }
  return words[word] as string;
}

function parse(ctx: Ctx, args: string[]): Asked {
  const ids: string[] = [];
  const options = new Map<string, string>();
  let again = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith("--")) {
      ids.push(arg);
      continue;
    }
    if (arg === "--again") {
      if (again) throw new UsageError("--again is there twice");
      again = true;
      continue;
    }
    if (!OPTIONS.includes(arg)) throw new UsageError(`unknown option ${clean(arg, 40)}`);
    const value = args[++i];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
    if (options.has(arg)) throw new UsageError(`${arg} is there twice`);
    options.set(arg, value);
  }
  if (ids.length !== 1) throw new UsageError("claim takes one issue id");
  const kind = options.get("--kind");
  const size = options.get("--size");
  const area = options.get("--area");
  if (kind === undefined || area === undefined) {
    throw new UsageError("claim needs --kind and --area");
  }
  const { labels } = ctx.config.linear;
  return {
    ref: issueRef(ids[0]),
    kind: named("--kind", kind, labels.kinds),
    size: size === undefined ? undefined : named("--size", size, labels.sizes),
    areas: [...new Set(area.split(",").map((a) => named("--area", a, labels.areas)))],
    again,
  };
}

async function read(client: LinearClient, ref: string): Promise<Found & { all: LabelNode[] }> {
  let issue: Found | undefined;
  const all = await allPages<LabelNode>(async (after) => {
    issue = (await client.query<{ issue: Found }>(gql.READ_FOR_CLAIM, { id: ref, after })).issue;
    return issue.labels;
  });
  return { ...(issue as Found), all };
}

const labelOf = (l: LabelNode): Label => ({ name: l.name, group: l.parent?.name ?? null });
const who = (assignee: Who) => (assignee === null ? "nobody" : clean(assignee.displayName, 60));

/** Everything that is decided and read before the one change. */
async function plan(ctx: Ctx, client: LinearClient, ids: Ids, asked: Asked) {
  const me = await ids.viewer();
  const mine = ctx.settings.me;
  if (!mine.includes(me.id.toLowerCase())) {
    throw new SetupRefusal('the user of this key is not in "me", so nothing was changed');
  }
  // Everything looked up by name comes first, so that the look at the issue is followed by the
  // change at once. Linear has no "only if unchanged", so this can only be kept short.
  const { labels, states } = ctx.config.linear;
  const stateId = await ids.state(states.inProgress);
  await ids.labels([asked.kind, ...asked.areas]);
  // Also the size, on its own: a work package takes none, so one that is missing stops nothing here.
  if (asked.size !== undefined) {
    await ids.labels([asked.size]).catch((error: unknown) => {
      if (!(error instanceof LinearError) || error.kind !== "rejected") throw error;
    });
  }
  const issue = await read(client, asked.ref);
  // A deleted issue is archived too, so this comes first.
  if (issue.trashed === true) throw new Refusal(`${issue.identifier} is deleted in Linear`);
  if (issue.archivedAt !== null) {
    throw new Refusal(`${issue.identifier} is archived in Linear; restore it there first`);
  }
  const has = issue.assignee;
  if (has !== null && !mine.includes(has.id.toLowerCase())) {
    throw new Refusal(`${issue.identifier} is assigned to ${who(has)}; not yours`);
  }
  if (FINISHED_TYPES.includes(issue.state.type)) {
    const state = clean(issue.state.name, 40);
    throw new Refusal(`${issue.identifier} is ${state}; a finished issue cannot be claimed`);
  }

  // One of my accounts holds it and it is being worked on: maybe by another agent with this key.
  if (has !== null && issue.state.type === "started" && !asked.again) {
    const state = clean(issue.state.name, 40);
    throw new Refusal(
      `${issue.identifier} is already claimed by your account (${state}); another agent may be on it. Only to go on with your own work: add --again`,
    );
  }

  const workPackage = issue.all.some((l) => labelIs(labelOf(l), labels.types.workPackage));
  const size = workPackage ? undefined : asked.size;
  const names = [asked.kind, ...(size === undefined ? [] : [size]), ...asked.areas];
  const found = await ids.labels(names);
  const wanted = [...new Set(names.map((n) => found.get(n) as string))];
  const replaced = [
    ...Object.values(labels.kinds),
    ...(workPackage || size !== undefined ? Object.values(labels.sizes) : []),
  ];
  const removed = issue.all
    .filter((l) => !wanted.includes(l.id) && replaced.some((n) => labelIs(labelOf(l), n)))
    .map((l) => l.id);
  const added = wanted.filter((id) => !issue.all.some((l) => l.id === id));

  const notes = [
    ...(workPackage ? ["(no size: work package)"] : []),
    ...(has?.id === me.id ? ["(was already yours)"] : []),
    ...(has !== null && has.id !== me.id ? [`(was held by your account ${who(has)})`] : []),
  ];
  return {
    me: me.id,
    id: issue.id,
    identifier: issue.identifier,
    input: {
      assigneeId: me.id,
      stateId,
      ...(added.length === 0 ? {} : { addedLabelIds: added }),
      ...(removed.length === 0 ? {} : { removedLabelIds: removed }),
    },
    wanted,
    removed,
    done: [`${states.inProgress}, ${names.join(", ")}`, ...notes].join(" "),
  };
}

type Plan = Awaited<ReturnType<typeof plan>>;

/** Whether the issue now is as the claim leaves it. */
const arrived = (now: Confirmed, p: Plan) => {
  const has = new Set(now.labels.nodes.map((l) => l.id));
  return (
    now.assignee?.id === p.me &&
    now.state.id === p.input.stateId &&
    p.wanted.every((id) => has.has(id)) &&
    !p.removed.some((id) => has.has(id))
  );
};

/** Read after the claim: it holds by now, so a failure here only leaves the note out. */
async function blockedBy(client: LinearClient, id: string): Promise<string> {
  try {
    const open = ((await readBlockers(client, [id])).get(id) ?? []).filter(
      (b) => !FINISHED_TYPES.includes(b.state.type),
    );
    return open.length === 0 ? "" : ` (blocked by ${open.map((b) => b.identifier).join(", ")})`;
  } catch {
    return " (blockers could not be read)";
  }
}

/** Send the claim once, then look. It is never sent a second time, also not after a wait. */
async function claim(client: LinearClient, ids: Ids, p: Plan): Promise<void> {
  let unsure = false;
  let refused: LinearError | null = null;
  try {
    const sent = await client.mutate<{ issueUpdate: { success: boolean } }>(gql.CLAIM_ISSUE, {
      id: p.id,
      input: p.input,
    });
    if (!sent.issueUpdate.success) throw new LinearError("rejected", "Linear did not do it");
  } catch (error) {
    if (!(error instanceof LinearError)) throw error;
    if (error.kind === "unreachable") {
      throw new Failure(`nothing was queued or changed: ${error.message}`);
    }
    if (error.kind === "rate_limited") throw error;
    if (error.kind === "rejected") {
      // A label or state that is remembered may be gone or retired. Linear can also answer in
      // part and still have made the change, so look before saying that nothing happened.
      ids.forget();
      refused = error;
    } else if (error.kind === "uncertain") unsure = true;
    else throw new Failure(`${p.identifier} was not claimed. ${error.message}`);
  }

  let now: Confirmed;
  try {
    now = (await client.query<{ issue: Confirmed }>(gql.CONFIRM_CLAIM, { id: p.id })).issue;
  } catch (error) {
    if (!(error instanceof LinearError)) throw error;
    throw new Failure(
      `it is not known whether the claim went through; run devflow linear show ${p.identifier}`,
    );
  }
  if (refused !== null && !arrived(now, p)) {
    throw new Failure(`${p.identifier} was not claimed. ${refused.message}`);
  }
  if (unsure && !arrived(now, p)) {
    throw new Failure(
      `the claim of ${p.identifier} did not arrive; nothing was claimed (assignee: ${who(now.assignee)})`,
    );
  }
  if (now.assignee?.id !== p.me) {
    throw new Refusal(`${p.identifier} is now assigned to ${who(now.assignee)}; not yours`);
  }
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  claim ID --kind K [--size S] --area A,B [--again]
  assigns the issue to you, sets it in progress and labels it; refused when it is someone else's,
  deleted, archived, or yours and in progress already (--again: to go on with your own work)
  --kind, --size, --area: the words of devflow.config.json; a work package gets no size
  Example: claim ACME-14 --kind feat --size small --area web`,
  async run(ctx, args) {
    const asked = parse(ctx, args);
    const { client, ids } = connect(ctx);
    const workspace = await liveWorkspace(ctx, ids);
    // The same lock as every write, so that a claim never overtakes a change that waits.
    const p = await ctx.state.lock(QUEUE_LOCK, async () => {
      if (queued(ctx.state).some((e) => e.workspace === workspace)) {
        throw new Failure("older changes are still waiting to be sent; nothing was changed");
      }
      const planned = await beforeWrite(() => plan(ctx, client, ids, asked));
      await claim(client, ids, planned);
      return planned;
    });
    ok(ctx, p.identifier, `claimed: ${p.done}${await blockedBy(client, p.id)}`);
  },
};
