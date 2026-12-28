import type { Command, Ctx } from "../../core/context.ts";
import { readInput } from "../../core/files.ts";
import { knownKeys } from "../../core/key.ts";
import { clean, Failure, hasKeyShape, ok, Refusal, UsageError } from "../../core/output.ts";
import { beforeWrite, connect, issueRef, QUEUED, sendWrite, writeWorkspace } from "../write.ts";

const PRIORITIES: Record<string, number> = { urgent: 1, high: 2, medium: 3, low: 4, none: 0 };
const ONCE = [
  "--type",
  "--parent",
  "--project",
  "--milestone",
  "--priority",
  "--body",
  "--kind",
  "--size",
  "--area",
];
const REPEATED = ["--label", "--blocked-by"];
const TITLE_MAX = 200;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
const NOT_ONE_LINE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;

function parse(args: string[]) {
  const once = new Map<string, string>();
  const repeated = new Map<string, string[]>(REPEATED.map((flag) => [flag, []]));
  const titles: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith("--")) {
      titles.push(arg);
      continue;
    }
    if (!ONCE.includes(arg) && !REPEATED.includes(arg)) {
      throw new UsageError(`unknown option ${clean(arg, 40)}`);
    }
    const value = args[++i];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
    const list = repeated.get(arg);
    if (list) list.push(value);
    else if (once.has(arg)) throw new UsageError(`${arg} is there twice`);
    else once.set(arg, value);
  }
  if (titles.length !== 1) throw new UsageError("new takes one title, in quotes");
  return { title: titles[0] as string, once, repeated };
}

/** The name in Linear for a left-hand word of the settings. */
function named(flag: string, word: string, words: Record<string, string>): string {
  if (!Object.hasOwn(words, word)) {
    const allowed = Object.keys(words).join(", ") || "(none set)";
    throw new UsageError(`${flag} ${clean(word, 40)} is unknown; allowed: ${allowed}`);
  }
  return words[word] as string;
}

function checkTitle(ctx: Ctx, title: string): void {
  const length = Array.from(title.trim()).length;
  if (length < 1 || length > TITLE_MAX || NOT_ONE_LINE.test(title)) {
    throw new UsageError(`the title must be one line of 1 to ${TITLE_MAX} characters`);
  }
  if (hasKeyShape(title) || knownKeys(ctx.env, ctx.cwd).some((key) => title.includes(key))) {
    throw new Refusal("the title holds a Linear key");
  }
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  new "TITLE" --type T [--parent ID] [--project P] [--milestone M] [--priority P] [--body FILE]
      [--kind K] [--size S] [--area A,B] [--label L] [--blocked-by ID]
  --type, --kind, --size, --area: the words of devflow.config.json
  --priority: urgent, high, medium, low or none; --milestone needs --project
  --label and --blocked-by can be given more than once
  Example: new "Add a login page" --type task --kind feat --size small --area web`,
  async run(ctx, args) {
    const { title, once, repeated } = parse(args);
    const { labels, projects, states } = ctx.config.linear;
    checkTitle(ctx, title);

    const type = once.get("--type");
    if (type === undefined) throw new UsageError("--type is needed");
    const names = [named("--type", type, labels.types)];
    const kind = once.get("--kind");
    if (kind !== undefined) names.push(named("--kind", kind, labels.kinds));
    const size = once.get("--size");
    if (size !== undefined) names.push(named("--size", size, labels.sizes));
    for (const area of once.get("--area")?.split(",") ?? []) {
      names.push(named("--area", area, labels.areas));
    }
    names.push(...(repeated.get("--label") as string[]));

    const priority = once.get("--priority");
    if (priority !== undefined && !Object.hasOwn(PRIORITIES, priority)) {
      throw new UsageError(`--priority is one of ${Object.keys(PRIORITIES).join(", ")}`);
    }
    const project = once.get("--project");
    const milestone = once.get("--milestone");
    if (milestone !== undefined && project === undefined) {
      throw new UsageError("--milestone needs --project");
    }
    const parentArg = once.get("--parent");
    const parent = parentArg === undefined ? undefined : issueRef(parentArg);
    const blockers = [...new Set((repeated.get("--blocked-by") as string[]).map(issueRef))];
    if (project === undefined && (projects.requiredFor as string[]).includes(type)) {
      throw new Refusal(`an issue of the type ${type} needs --project`);
    }
    const file = once.get("--body");
    const description = file === undefined ? undefined : readInput(ctx, file);

    const { client, ids } = connect(ctx);
    await writeWorkspace(ctx, ids);
    const input = await beforeWrite(async () => {
      const teamId = await ids.team();
      const stateId = await ids.state(states.backlog);
      const found = await ids.labels([...new Set(names)]);
      const projectId = project === undefined ? undefined : await ids.project(project);
      const projectMilestoneId =
        milestone === undefined ? undefined : await ids.milestone(projectId as string, milestone);
      return {
        teamId,
        title: title.trim(),
        stateId,
        labelIds: [...new Set(found.values())],
        ...(description === undefined ? {} : { description }),
        ...(priority === undefined ? {} : { priority: PRIORITIES[priority] }),
        ...(parent === undefined ? {} : { parentId: parent }),
        ...(projectId === undefined ? {} : { projectId }),
        ...(projectMilestoneId === undefined ? {} : { projectMilestoneId }),
      };
    });
    const clientId = ctx.newId();
    const created = await sendWrite(ctx, client, ids, {
      op: "issueCreate",
      ref: clientId,
      what: `create "${clean(title, 60)}"`,
      input,
      clientId,
    });
    const ref = created.status === "done" ? created.ref : clientId;

    const failed: string[] = [];
    let why = "";
    for (const blocker of blockers) {
      try {
        const sent = await sendWrite(ctx, client, ids, {
          op: "relationCreate",
          ref,
          what: `blocker ${blocker}`,
          input: { issueId: blocker, relatedIssueId: clientId, type: "blocks" },
          clientId: ctx.newId(),
        });
        if (sent.status === "queued" && created.status === "done") {
          ctx.err(`the blocker ${blocker} is queued`);
        }
      } catch (error) {
        failed.push(blocker);
        why ||= error instanceof Error ? error.message : String(error);
      }
    }
    if (failed.length > 0) {
      const which =
        failed.length === 1
          ? `the blocker ${failed[0]} was`
          : `the blockers ${failed.join(", ")} were`;
      throw new Failure(`${ref} was created, but ${which} not set: ${why}`);
    }
    if (created.status === "queued") return ok(ctx, ref, QUEUED);
    ok(ctx, ref, `created "${clean(title.trim(), 150)}"`);
  },
};
