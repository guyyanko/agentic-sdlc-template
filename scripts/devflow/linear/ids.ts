// Turns names into Linear ids and remembers them in the state folder, in the file "ids".

import { allPages, type LinearClient, LinearError, oneLine } from "./client.ts";
import * as gql from "./gql/ids.ts";

export type JsonStore = {
  read<T>(name: string): T | null;
  write(name: string, value: unknown): void;
};

export type Ids = {
  /** The workspace the key opens: asked once, live. A failure holds as long as an answer. */
  workspace(): Promise<{ id: string; urlKey: string }>;
  rememberedWorkspace(): { id: string; urlKey: string } | null;
  viewer(): Promise<{ id: string; displayName: string }>;
  team(): Promise<string>;
  state(name: string): Promise<string>;
  labels(names: string[]): Promise<Map<string, string>>;
  projectStatus(type: "started" | "completed" | "planned" | "backlog"): Promise<string>;
  project(name: string): Promise<string>;
  milestone(projectId: string, name: string): Promise<string>;
  forget(): void;
};

type Workspace = { id: string; urlKey: string };
type Named = { id: string; name: string };
type Label = Named & {
  isGroup: boolean;
  retired: boolean;
  group: string | null;
  team: string | null;
};
type Status = Named & { type: string; position: number };
type Entry = {
  workspace?: Workspace;
  teamId?: string;
  states?: Named[];
  labels?: Label[];
  statuses?: Status[];
  projects?: Named[];
  milestones?: Record<string, Named[]>;
};
type File = Record<string, Entry>;
type Page<N> = { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Answer = { organization: Workspace };
type Found = { id: string } | { problem: string };

const lower = (s: string) => s.trim().toLowerCase();
const shown = (s: string) => oneLine(s, 60);

/** Edit distance, to offer the names that look most like the one asked for. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(swap, (row[j] as number) + 1, (next[j - 1] as number) + 1));
    }
    row = next;
  }
  return row[b.length] as number;
}

function close(wanted: string, names: string[]): string {
  const want = lower(wanted).slice(0, 60);
  const near = [...new Set(names)]
    .map((name) => ({ name, d: distance(want, lower(name).slice(0, 60)) }))
    .sort((a, b) => a.d - b.d || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map((n) => `"${shown(n.name)}"`);
  return near.length > 0 ? `; close names: ${near.join(", ")}` : "";
}

/** The one item of that name, or why there is none. */
function byName(what: string, name: string, items: Named[]): Found {
  const hits = items.filter((i) => lower(i.name) === lower(name));
  if (hits.length === 1) return { id: (hits[0] as Named).id };
  if (hits.length > 1) return { problem: `${what} "${shown(name)}" is there ${hits.length} times` };
  const names = items.map((i) => i.name);
  return { problem: `no ${what} "${shown(name)}"${close(name, names)}` };
}

function byLabel(name: string, all: Label[], teamKey: string): Found {
  const usable = all.filter(
    (l) => !l.isGroup && !l.retired && (l.team === null || l.team === teamKey),
  );
  let hits = usable.filter((l) => lower(l.name) === lower(name));
  const slash = name.indexOf("/");
  if (hits.length === 0 && slash > 0) {
    const group = lower(name.slice(0, slash));
    const child = lower(name.slice(slash + 1));
    hits = usable.filter((l) => lower(l.group ?? "") === group && lower(l.name) === child);
  }
  const own = hits.filter((l) => l.team !== null);
  if (own.length > 0) hits = own;
  if (hits.length === 1) return { id: (hits[0] as Label).id };
  const full = (l: Label) => (l.group === null ? l.name : `${l.group}/${l.name}`);
  if (hits.length > 1) {
    const which = hits.map((l) => `"${shown(full(l))}"`).join(", ");
    return { problem: `label "${shown(name)}" is there ${hits.length} times: ${which}` };
  }
  return { problem: `no label "${shown(name)}"${close(name, usable.map(full))}` };
}

const refused = (message: string) => new LinearError("rejected", message);

/**
 * `named` is the workspace of the settings. What a key of another workspace reads is used and
 * never remembered, so it cannot replace what is known of the right one.
 */
export function createIds(
  client: LinearClient,
  store: JsonStore,
  teamKey: string,
  named?: string,
): Ids {
  let foreign = false;
  let opened: Promise<Workspace> | undefined;
  const load = (): Entry => ({ ...(store.read<File>("ids")?.[teamKey] ?? {}) });
  const save = (change: Partial<Entry>): void => {
    if (foreign) return;
    const file = { ...(store.read<File>("ids") ?? {}) };
    file[teamKey] = { ...file[teamKey], ...change };
    store.write("ids", file);
  };
  const forget = (): void => {
    const file = { ...(store.read<File>("ids") ?? {}) };
    delete file[teamKey];
    store.write("ids", file);
  };

  /** One live read. An answer from another workspace drops everything remembered for the team. */
  async function live<T>(doc: string, vars?: object): Promise<T & Answer> {
    const answer = await client.query<T & Answer>(doc, vars);
    const { id, urlKey } = answer.organization;
    if (named !== undefined && urlKey !== named) {
      foreign = true;
      return answer;
    }
    const known = load().workspace;
    if (known !== undefined && known.id !== id) forget();
    if (known?.id !== id || known.urlKey !== urlKey) save({ workspace: { id, urlKey } });
    return answer;
  }

  const pages = <N>(doc: string, pick: (a: Record<string, unknown>) => Page<N>, vars?: object) =>
    allPages<N>(async (after) =>
      pick(await live<Record<string, unknown>>(doc, { ...vars, after })),
    );

  /** Ask the remembered list; when it does not give one answer, read it afresh once. */
  async function lookup<L>(
    cached: L | undefined,
    read: () => Promise<L>,
    ask: (list: L) => Found[],
  ): Promise<string[]> {
    let found = cached === undefined ? null : ask(cached);
    if (found === null || found.some((f) => "problem" in f)) found = ask(await read());
    const problems = found.flatMap((f) => ("problem" in f ? [f.problem] : []));
    if (problems.length > 0) throw refused(problems.join("; "));
    return found.map((f) => (f as { id: string }).id);
  }

  /** Read live and remember; when Linear does not answer, use what was remembered. */
  async function liveOrCached(
    what: string,
    name: string,
    read: () => Promise<Named[]>,
    cached: () => Named[] | undefined,
  ): Promise<string> {
    let list: Named[];
    try {
      list = await read();
    } catch (e) {
      const offline =
        e instanceof LinearError && (e.kind === "unreachable" || e.kind === "uncertain");
      const found = offline ? byName(what, name, cached() ?? []) : null;
      if (found && "id" in found) return found.id;
      throw e;
    }
    const found = byName(what, name, list);
    if ("problem" in found) throw refused(found.problem);
    return found.id;
  }

  const one = async (ids: Promise<string[]>) => (await ids)[0] as string;

  return {
    forget,

    workspace() {
      opened ??= live<object>(gql.ORGANIZATION).then((a) => a.organization);
      return opened;
    },

    rememberedWorkspace: () => load().workspace ?? null,

    async viewer() {
      return (await live<{ viewer: { id: string; displayName: string } }>(gql.VIEWER)).viewer;
    },

    async team() {
      const cached = load().teamId;
      if (cached !== undefined) return cached;
      const teams = await pages<{ id: string; key: string }>(
        gql.TEAMS,
        (a) => a.teams as Page<{ id: string; key: string }>,
      );
      const team = teams.find((t) => t.key === teamKey);
      if (!team) {
        const keys = teams.map((t) => t.key);
        throw refused(`no team with the key "${shown(teamKey)}"${close(teamKey, keys)}`);
      }
      save({ teamId: team.id });
      return team.id;
    },

    state(name) {
      const read = async () => {
        const states = await pages<Named>(gql.STATES, (a) => a.workflowStates as Page<Named>, {
          key: teamKey,
        });
        save({ states });
        return states;
      };
      return one(lookup(load().states, read, (list) => [byName("state", name, list)]));
    },

    async labels(names) {
      type Raw = Named & {
        isGroup: boolean;
        retiredBy: unknown;
        parent: { name: string } | null;
        team: { key: string } | null;
      };
      const read = async () => {
        const raw = await pages<Raw>(gql.LABELS, (a) => a.issueLabels as Page<Raw>);
        const labels = raw.map((l) => ({
          id: l.id,
          name: l.name,
          isGroup: l.isGroup,
          retired: l.retiredBy !== null,
          group: l.parent?.name ?? null,
          team: l.team?.key ?? null,
        }));
        save({ labels });
        return labels;
      };
      if (names.length === 0) return new Map();
      const found = await lookup(load().labels, read, (list) =>
        names.map((n) => byLabel(n, list, teamKey)),
      );
      return new Map(names.map((n, i) => [n, found[i] as string]));
    },

    projectStatus(type) {
      const read = async () => {
        const statuses = await pages<Status>(
          gql.PROJECT_STATUSES,
          (a) => a.projectStatuses as Page<Status>,
        );
        save({ statuses });
        return statuses;
      };
      // Several statuses may share a type: the first one in Linear's order is used.
      const first = (list: Status[]): Found[] => {
        const hit = list.filter((s) => s.type === type).sort((a, b) => a.position - b.position)[0];
        return [hit ? { id: hit.id } : { problem: `no project status of the type "${type}"` }];
      };
      return one(lookup(load().statuses, read, first));
    },

    project(name) {
      const read = async () => {
        const projects = await pages<Named>(
          gql.PROJECTS,
          (a) => {
            const team = (a.teams as { nodes: { projects: Page<Named> }[] }).nodes[0];
            if (!team) throw refused(`no team with the key "${shown(teamKey)}"`);
            return team.projects;
          },
          { key: teamKey },
        );
        save({ projects });
        return projects;
      };
      return liveOrCached("project", name, read, () => load().projects);
    },

    milestone(projectId, name) {
      const read = async () => {
        const list = await pages<Named>(gql.MILESTONES, (a) => a.projectMilestones as Page<Named>, {
          projectId,
        });
        save({ milestones: { ...load().milestones, [projectId]: list } });
        return list;
      };
      return liveOrCached("milestone", name, read, () => load().milestones?.[projectId]);
    },
  };
}
