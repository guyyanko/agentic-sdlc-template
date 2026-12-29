// `devflow linear project`: the rare project work.
import type { Command, Ctx } from "../../core/context.ts";
import { readInput } from "../../core/files.ts";
import { knownKeys } from "../../core/key.ts";
import { answer, clean, Failure, holdsKey, ok, Refusal, UsageError } from "../../core/output.ts";
import { allPages, type LinearClient, LinearError } from "../client.ts";
import * as gql from "../gql/work.ts";
import type { Ids } from "../ids.ts";
import { QUEUE_LOCK, queued } from "../queue.ts";
import { printList } from "../read.ts";
import { FINISHED_TYPES } from "../roadmap.ts";
import {
  beforeWrite,
  connect,
  deliver,
  hasName,
  liveWorkspace,
  milestonesOf,
  NotKnown,
  notFinished,
  projectExists,
  projectStatusType,
  QUEUED,
  sendWrite,
  usesRememberedIds,
  type Write,
  writeWorkspace,
} from "../write.ts";

const NAME_MAX = 200;
const HEALTH = ["onTrack", "atRisk", "offTrack"];
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
const NOT_ONE_LINE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;

/** A name or title that goes to Linear: one line, and no key in it. */
export function checkName(ctx: Ctx, what: string, text: string): void {
  const length = Array.from(text.trim()).length;
  if (length < 1 || length > NAME_MAX || NOT_ONE_LINE.test(text)) {
    throw new UsageError(`the ${what} must be one line of 1 to ${NAME_MAX} characters`);
  }
  if (holdsKey(text, knownKeys(ctx.env, ctx.cwd))) {
    throw new Refusal(`the ${what} holds a Linear key`);
  }
}

/** The arguments that are not options, and the one option a command may take. */
function parse(args: string[], count: number, option?: string) {
  const plain: string[] = [];
  let value: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith("--")) plain.push(arg);
    else if (arg !== option) throw new UsageError(`unknown option ${clean(arg, 40)}`);
    else if (value !== undefined) throw new UsageError(`${arg} is there twice`);
    else {
      value = args[++i];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError(`${arg} needs a value`);
      }
    }
  }
  if (plain.length !== count) throw new UsageError("wrong number of arguments for this command");
  return { plain, value };
}

const quoted = (name: string) => `"${clean(name, 60)}"`;

/** Today or not, the date must be one the calendar has. */
function checkDate(date: string): void {
  const time = Date.parse(`${date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    Number.isNaN(time) ||
    new Date(time).toISOString().slice(0, 10) !== date
  ) {
    throw new UsageError("--date is a day such as 2026-03-31");
  }
}

/** Send one write and answer for it. */
async function send(ctx: Ctx, client: LinearClient, ids: Ids, write: Write, done: string) {
  const sent = await sendWrite(ctx, client, ids, write);
  ok(ctx, write.ref, sent.status === "queued" ? QUEUED : done);
}

async function create(ctx: Ctx, args: string[]): Promise<void> {
  const { plain, value } = parse(args, 1, "--body");
  const name = (plain[0] as string).trim();
  checkName(ctx, "name", plain[0] as string);
  const content = value === undefined ? undefined : readInput(ctx, value);
  const { client, ids } = connect(ctx);
  await writeWorkspace(ctx, ids);
  const teamId = await beforeWrite(async () => {
    const team = await ids.team();
    if (await projectExists(client, team, name)) {
      throw new Refusal(`there is a project ${quoted(name)} already`);
    }
    return team;
  });
  const input = { name, teamIds: [teamId], ...(content === undefined ? {} : { content }) };
  const clientId = ctx.newId();
  const write = { op: "projectCreate" as const, ref: quoted(name), what: "new project" };
  const done = 'created, not started; "linear next" looks at it only after "linear project start"';
  await send(ctx, client, ids, { ...write, input, clientId }, done);
}

async function update(ctx: Ctx, args: string[]): Promise<void> {
  const { plain, value: health } = parse(args, 2, "--health");
  const [name, file] = plain as [string, string];
  if (health !== undefined && !HEALTH.includes(health)) {
    throw new UsageError(`--health is one of ${HEALTH.join(", ")}`);
  }
  const body = readInput(ctx, file);
  const { client, ids } = connect(ctx);
  await writeWorkspace(ctx, ids);
  const projectId = await beforeWrite(() => ids.project(name));
  const input = { projectId, body, ...(health === undefined ? {} : { health }) };
  const clientId = ctx.newId();
  const write = { op: "projectUpdateCreate" as const, ref: quoted(name), what: "status update" };
  const done = `status update posted${health === undefined ? "" : ` (${health})`}`;
  await send(ctx, client, ids, { ...write, input, clientId }, done);
}

type ProjectIssue = {
  state: { type: string };
  projectMilestone: { id: string } | null;
};

/** The issues of a project that are not archived; with `open`, only the unfinished ones. */
function issuesOf(client: LinearClient, projectId: string, open = false) {
  const filter = {
    project: { id: { eq: projectId } },
    ...(open ? { state: { type: { nin: FINISHED_TYPES } } } : {}),
  };
  type Page = {
    nodes: ProjectIssue[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
  return allPages<ProjectIssue>(
    async (after) =>
      (await client.query<{ issues: Page }>(gql.PROJECT_ISSUES, { filter, after })).issues,
  );
}

/** How far a milestone is, from its issues. */
function progress(issues: ProjectIssue[]): string {
  if (issues.length === 0) return "no issues";
  const open = issues.filter((i) => !FINISHED_TYPES.includes(i.state.type)).length;
  return open === 0 ? "done" : `${open} of ${issues.length} open`;
}

async function milestones(ctx: Ctx, args: string[]): Promise<void> {
  const [name] = parse(args, 1).plain as [string];
  const { client, ids } = connect(ctx);
  const projectId = await ids.project(name);
  const all = await milestonesOf(client, projectId);
  if (all.length === 0) return ok(ctx, quoted(name), "has no milestones");
  const issues = await issuesOf(client, projectId);
  const lines = all.map((m) => {
    const own = issues.filter((i) => i.projectMilestone?.id === m.id);
    const target = m.targetDate === null ? "no target date" : `target ${clean(m.targetDate, 10)}`;
    return answer(`milestone "${clean(m.name, 80)}": ${progress(own)}, ${target}`);
  });
  printList(ctx, lines);
}

async function milestone(ctx: Ctx, args: string[]): Promise<void> {
  const { plain, value: date } = parse(args, 2, "--date");
  const [project, title] = plain as [string, string];
  checkName(ctx, "title", title);
  if (date !== undefined) checkDate(date);
  const { client, ids } = connect(ctx);
  await writeWorkspace(ctx, ids);
  const projectId = await beforeWrite(async () => {
    const id = await ids.project(project);
    if (hasName(await milestonesOf(client, id), title)) {
      throw new Refusal(`${quoted(project)} has a milestone ${quoted(title)} already`);
    }
    return id;
  });
  const input = {
    projectId,
    name: title.trim(),
    ...(date === undefined ? {} : { targetDate: date }),
  };
  const clientId = ctx.newId();
  const write = { op: "milestoneCreate" as const, ref: quoted(project), what: "milestone" };
  const done = `milestone ${quoted(title.trim())} added${date === undefined ? "" : ` (${date})`}`;
  await send(ctx, client, ids, { ...write, input, clientId }, done);
}

type StatusChange = {
  op: "projectUpdate" | "projectStart";
  what: string;
  /** The word of the answer: what the project is after it. */
  done: "completed" | "started";
  /** The status to set, or null when the project has one of this type and nothing is sent. */
  statusFor(client: LinearClient, ids: Ids, id: string, ref: string): Promise<string | null>;
};

/** A change of status needs a live look at the project, so it is sent at once or not at all. */
async function changeStatus(ctx: Ctx, args: string[], change: StatusChange): Promise<void> {
  const [name] = parse(args, 1).plain as [string];
  const { client, ids } = connect(ctx);
  const workspace = await liveWorkspace(ctx, ids);
  const answered = await ctx.state.lock(QUEUE_LOCK, async () => {
    // A change that waits may add an issue to the project.
    if (queued(ctx.state).some((e) => e.workspace === workspace)) {
      throw new Failure("older changes are still waiting to be sent; nothing was changed");
    }
    const already = `is ${change.done} already`;
    const { id, statusId } = await beforeWrite(async () => {
      const id = await ids.project(name);
      return { id, statusId: await change.statusFor(client, ids, id, quoted(name)) };
    });
    if (statusId === null) return already;
    const write = {
      op: change.op,
      ref: quoted(name),
      what: change.what,
      id,
      input: { statusId },
    };
    const result = await deliver(client, {
      ...write,
      entry: ctx.newId(),
      workspace,
      attempted: false,
    });
    if (result.rejected && usesRememberedIds(write)) ids.forget();
    if (result.status === "done") {
      // Linear may answer a change without the record.
      return (result.returned as { already?: true } | null)?.already ? already : change.done;
    }
    const { error } = result;
    if ((result.status === "keep" && result.maybeWritten) || error instanceof NotKnown) {
      throw new Failure(
        `it is not known whether ${quoted(name)} was ${change.done}; look at the project in Linear before you run the command again`,
      );
    }
    if (error instanceof LinearError && error.kind === "unreachable") {
      throw new Failure(`nothing was queued or changed: ${error.message}`);
    }
    throw error;
  });
  ok(ctx, quoted(name), answered);
}

const complete = (ctx: Ctx, args: string[]) =>
  changeStatus(ctx, args, {
    op: "projectUpdate",
    what: "completion",
    done: "completed",
    async statusFor(client, ids, id, ref) {
      const left = (await issuesOf(client, id, true)).length;
      if (left > 0) {
        const issues = left === 1 ? "1 unfinished issue" : `${left} unfinished issues`;
        throw new Refusal(`${ref} still has ${issues}; not completed`);
      }
      return ids.projectStatus("completed");
    },
  });

const start = (ctx: Ctx, args: string[]) =>
  changeStatus(ctx, args, {
    op: "projectStart",
    what: "start",
    done: "started",
    async statusFor(client, ids, id, ref) {
      const type = await projectStatusType(client, id);
      notFinished(ref, type);
      return type === "started" ? null : ids.projectStatus("started");
    },
  });

const ACTIONS: Record<string, (ctx: Ctx, args: string[]) => Promise<void>> = {
  create,
  start,
  update,
  milestones,
  milestone,
  complete,
};

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  project create "NAME" [--body FILE]
  project start "NAME"
  project update "NAME" FILE [--health onTrack|atRisk|offTrack]
  project milestones "NAME"
  project milestone "NAME" "TITLE" [--date YYYY-MM-DD]
  project complete "NAME"
  start lets next see the project's issues; a completed or canceled project stays as it is
  update posts a status update; complete is refused while unfinished issues remain
  Example: project milestone "Harbor" "Beta" --date 2026-03-31`,
  async run(ctx, [action, ...args]) {
    const run = Object.hasOwn(ACTIONS, action ?? "") ? ACTIONS[action as string] : undefined;
    if (run === undefined) {
      throw new UsageError(
        "project takes create, start, update, milestones, milestone or complete",
      );
    }
    await run(ctx, args);
  },
};
