// `devflow linear setup`: create the labels of the settings that the team does not have. Nothing
// is renamed, changed or removed, and nothing is queued: it is all read live, then done or not.
import type { Command, Ctx } from "../../core/context.ts";
import { answer, clean, Failure, ok, Refusal, UsageError } from "../../core/output.ts";
import { allPages, type LinearClient, LinearError } from "../client.ts";
import * as gql from "../gql/setup.ts";
import { clientFor, noTeam } from "../read.ts";
import { sameWorkspace, writableWorkspace } from "../workspace.ts";

type Page<N> = { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Label = {
  id: string;
  name: string;
  isGroup: boolean;
  retiredBy: { id: string } | null;
  parent: { id: string; name: string } | null;
  team: { key: string } | null;
};
/** What to do about one label of the settings. `missing` is what only a person can put right. */
type Verdict =
  | { kind: "there"; note?: string }
  | { kind: "create"; want: string; name: string; parentId?: string }
  | { kind: "missing"; line: string };

const lower = (text: string) => text.trim().toLowerCase();
const shown = (text: string) => `"${clean(text, 60)}"`;
const many = (n: number) => (n === 1 ? "1 label" : `${n} labels`);
const usable = (l: Label) => !l.isGroup && l.retiredBy === null;
/** The team's own, when there is one, goes before the workspace's. */
const own = (list: Label[]) => {
  const team = list.filter((l) => l.team !== null);
  return team.length > 0 ? team : list;
};

/** `labels` are those of the team and of the workspace; `want` is `Name` or `Group/Name`. */
function judge(want: string, labels: Label[]): Verdict {
  const wanted = want.trim();
  const slash = wanted.indexOf("/");
  const path = slash > 0 && slash < wanted.length - 1;
  const group = path ? wanted.slice(0, slash) : "";
  const name = path ? wanted.slice(slash + 1) : wanted;
  const full = (l: Label) => (l.parent === null ? l.name : `${l.parent.name}/${l.name}`);

  let named = labels.filter((l) => lower(l.name) === lower(wanted));
  let spelled = (l: Label) => l.name;
  if (path && !named.some(usable)) {
    const children = labels.filter(
      (l) => lower(l.parent?.name ?? "") === lower(group) && lower(l.name) === lower(name),
    );
    if (children.length > 0) {
      named = children;
      spelled = full;
    }
  }
  const written = (l: Label) =>
    spelled(l) === wanted ? "" : ` (written ${shown(spelled(l))} in Linear)`;
  const no = (why: string): Verdict => ({
    kind: "missing",
    line: `label ${shown(wanted)}: ${why}`,
  });

  const hits = own(named.filter(usable));
  const [hit, second] = hits;
  if (hit !== undefined && second === undefined) {
    return spelled(hit) === wanted
      ? { kind: "there" }
      : {
          kind: "there",
          note: `label ${shown(wanted)}: written ${shown(spelled(hit))} in Linear; it is used as it is`,
        };
  }
  if (hit !== undefined) {
    return no(`there ${hits.length} times; keep one of them in Linear`);
  }
  const retired = named.find((l) => l.retiredBy !== null);
  if (retired !== undefined) return no(`retired, restore it in Linear${written(retired)}`);
  const [asGroup] = named;
  if (asGroup !== undefined) {
    return no(`is a label group, which cannot be put on an issue${written(asGroup)}`);
  }
  if (!path) return { kind: "create", want: wanted, name };

  const sameName = labels.filter((l) => lower(l.name) === lower(group));
  const groups = own(sameName.filter((l) => l.isGroup));
  const [parent, other] = groups;
  if (parent === undefined) {
    return no(
      sameName.length > 0
        ? `${shown(group)} is a label, not a group; make the group by hand in Linear`
        : `the group ${shown(group)} is missing; make it in Linear, then run setup again`,
    );
  }
  if (other !== undefined) return no(`the group ${shown(group)} is there ${groups.length} times`);
  if (parent.retiredBy !== null) {
    return no(`the group ${shown(parent.name)} is retired, restore it in Linear`);
  }
  return { kind: "create", want: wanted, name, parentId: parent.id };
}

/** `check` compares the workspace of the key, before anything else is made of the answer. */
async function readStates(ctx: Ctx, client: LinearClient, check: boolean) {
  const { team: key, workspace } = ctx.config.linear;
  let teamId = "";
  const states = await allPages<{ name: string }>(async (after) => {
    const found = await client.query<{
      organization: { urlKey: string };
      teams: { nodes: { id: string; states: Page<{ name: string }> }[] };
    }>(gql.STATES, { key, after });
    const compare = check ? sameWorkspace : writableWorkspace;
    compare(found.organization.urlKey, workspace);
    const team = found.teams.nodes[0];
    if (team === undefined) throw noTeam(key);
    teamId = team.id;
    return team.states;
  });
  return { teamId, names: states.map((s) => s.name) };
}

/** Labels of the team and of the workspace, live; another team's labels do not count. */
async function readLabels(ctx: Ctx, client: LinearClient): Promise<Label[]> {
  const all = await allPages<Label>(
    async (after) =>
      (await client.query<{ issueLabels: Page<Label> }>(gql.LABELS, { after })).issueLabels,
  );
  return all.filter((l) => l.team === null || l.team.key === ctx.config.linear.team);
}

type Created = { created: number; failed: number; why: string };
type Creation = Extract<Verdict, { kind: "create" }>;

/**
 * One label at a time, each with an id chosen here. After an answer that leaves it open whether
 * the label was made, the labels are read again before going on, and nothing is sent twice.
 */
async function create(
  ctx: Ctx,
  client: LinearClient,
  teamId: string,
  wanted: Creation[],
): Promise<Created> {
  const result: Created = { created: 0, failed: 0, why: "" };
  const made = (want: string) => {
    result.created += 1;
    ctx.err(answer(`created label ${shown(want)}`));
  };
  for (const [i, one] of wanted.entries()) {
    const input = {
      id: ctx.newId(),
      teamId,
      name: one.name,
      ...(one.parentId === undefined ? {} : { parentId: one.parentId }),
    };
    try {
      const sent = await client.mutate<{ issueLabelCreate: { success: boolean } }>(
        gql.LABEL_CREATE,
        { input },
      );
      if (sent.issueLabelCreate?.success !== true) {
        throw new LinearError("rejected", "Linear did not do it");
      }
      made(one.want);
    } catch (error) {
      if (!(error instanceof LinearError)) throw error;
      if (error.kind !== "uncertain" && error.kind !== "rejected") {
        // Nothing more can be sent now.
        result.failed += wanted.length - i;
        result.why ||= error.message;
        return result;
      }
      let now: Label[];
      try {
        now = await readLabels(ctx, client);
      } catch (again) {
        if (!(again instanceof LinearError)) throw again;
        const unknown = shown(one.want);
        throw new Failure(
          `setup: created ${many(result.created)}; not known whether ${unknown} was made; run setup again`,
        );
      }
      if (now.some((l) => l.id === input.id)) made(one.want);
      else if (judge(one.want, now).kind !== "there") {
        result.failed += 1;
        result.why ||= error.message;
      }
    }
  }
  return result;
}

/** At most `limits.listItems` lines, then how many are left. */
function list(ctx: Ctx, lines: string[], to: (line: string) => void): void {
  const max = ctx.config.limits.listItems;
  for (const line of lines.slice(0, max)) to(answer(line));
  if (lines.length > max) to(answer(`… and ${lines.length - max} more`));
}

async function run(ctx: Ctx, args: string[]): Promise<void> {
  const check = args[0] === "--check";
  if (args.length > (check ? 1 : 0)) throw new UsageError("setup takes only --check");
  const { states, labels } = ctx.config.linear;
  const client = clientFor(ctx);

  const team = await readStates(ctx, client, check);
  const known = await readLabels(ctx, client);

  const names = new Map<string, string>();
  for (const group of [labels.types, labels.kinds, labels.sizes, labels.areas]) {
    for (const name of Object.values(group)) names.set(lower(name), name);
  }
  const verdicts = [...names.values()].map((name) => judge(name, known));
  const there = new Set(team.names.map(lower));
  const noStates = [...new Set(Object.values(states))]
    .filter((name) => !there.has(lower(name)))
    .map((name) => `missing state ${shown(name)}: add it by hand in Linear (the team's workflow)`);

  const creations = verdicts.filter((v) => v.kind === "create");
  const byHand = [...verdicts.flatMap((v) => (v.kind === "missing" ? [v.line] : [])), ...noStates];
  const notes = verdicts.flatMap((v) => (v.kind === "there" && v.note ? [v.note] : []));
  const lines = [...byHand, ...notes];

  if (check) {
    const all = [...creations.map((c) => `missing label ${shown(c.want)}`), ...lines];
    list(ctx, all, ctx.out);
    const missing = creations.length + byHand.length;
    if (missing > 0) throw new Refusal(`setup: ${missing} missing`);
    return ok(ctx, "setup", "all labels and states are there");
  }

  list(ctx, lines, ctx.err);
  const { created, failed, why } = await create(ctx, client, team.teamId, creations);
  const done = `created ${many(created)}`;
  if (failed > 0) throw new Failure(`setup: ${done}, ${failed} not created: ${why}`);
  if (byHand.length > 0) {
    if (created === 0) throw new Refusal(`setup: ${byHand.length} missing`);
    throw new Failure(`setup: ${done}; ${byHand.length} still missing, listed above`);
  }
  ok(ctx, "setup", created === 0 ? "nothing to create; all is there" : done);
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  setup [--check]               create missing labels; never rename or remove
  --check prints one line per missing or odd item and makes nothing; exit 0 when all is there.
  Like every command that asks Linear, it first sends the changes that wait in the queue.
  States and label groups that are missing are made by hand in Linear.
  Example: devflow linear setup --check`,
  run,
};
