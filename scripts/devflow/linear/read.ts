// Shared reading of issues. Every list is read to the end, and any error fails the command:
// nothing is decided on half an answer.
import type { Ctx } from "../core/context.ts";
import { answer, clean, Failure, type Keys } from "../core/output.ts";
import { allPages, createClient, type LinearClient } from "./client.ts";
import * as gql from "./gql/read.ts";
import {
  type Blocker,
  byIdentifier,
  FINISHED_TYPES,
  type Label,
  labelIs,
  questionsBelow,
} from "./roadmap.ts";

/** What is known of one issue, live or in the local copy. No comments and no relations. */
export type Issue = {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  state: { name: string; type: string; position: number };
  assignee: { id: string; name: string } | null;
  labels: Label[];
  parent: { id: string; identifier: string } | null;
  project: { id: string; name: string } | null;
  milestone: { id: string; name: string } | null;
  sortOrder: number;
  updatedAt: string;
  archivedAt: string | null;
  /** In Linear's trash. A copy written by an older version does not have it. */
  trashed: boolean;
};
export type Comment = { id: string; body: string; createdAt: string; author: string | null };

type Page<N> = { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type RawLabel = { name: string; parent: { name: string } | null };
type RawIssue = Omit<Issue, "assignee" | "labels" | "milestone" | "trashed"> & {
  trashed: boolean | null;
  assignee: { id: string; displayName: string } | null;
  labels: Page<RawLabel>;
  projectMilestone: { id: string; name: string } | null;
};
type RawRelation = { type: string; issue: Blocker };

export const clientFor = (ctx: Ctx): LinearClient => createClient(ctx.clientOptions());

/** The first page is here already; read the others, if there are any. */
async function rest<N>(first: Page<N>, more: (after: string) => Promise<Page<N>>): Promise<N[]> {
  return allPages<N>(async (after) => (after === null ? first : more(after)));
}

async function toIssue(client: LinearClient, raw: RawIssue): Promise<Issue> {
  const labels = await rest(raw.labels, async (after) => {
    const found = await client.query<{ issue: { labels: Page<RawLabel> } }>(gql.ISSUE_LABELS, {
      id: raw.id,
      after,
    });
    return found.issue.labels;
  });
  return {
    id: raw.id,
    identifier: raw.identifier,
    title: raw.title,
    description: raw.description,
    state: raw.state,
    assignee: raw.assignee && { id: raw.assignee.id, name: raw.assignee.displayName },
    labels: labels.map((l) => ({ name: l.name, group: l.parent?.name ?? null })),
    parent: raw.parent,
    project: raw.project,
    milestone: raw.projectMilestone,
    sortOrder: raw.sortOrder,
    updatedAt: raw.updatedAt,
    archivedAt: raw.archivedAt,
    trashed: raw.trashed === true,
  };
}

export const noTeam = (key: string) =>
  new Failure(`no team with the key "${clean(key, 40)}" in Linear`);

/** Every issue of the project's team that the filter lets through. */
export async function readIssues(
  ctx: Ctx,
  client: LinearClient,
  filter: object = {},
  o: { includeArchived?: boolean; orderBy?: "updatedAt" } = {},
): Promise<{ workspace: string; issues: Issue[] }> {
  const key = ctx.config.linear.team;
  let workspace = "";
  const raw = await allPages<RawIssue>(async (after) => {
    const found = await client.query<{
      organization: { id: string };
      teams: { nodes: unknown[] };
      issues: Page<RawIssue>;
    }>(gql.ISSUES, {
      key,
      after,
      filter: { ...filter, team: { key: { eq: key } } },
      includeArchived: o.includeArchived ?? false,
      orderBy: o.orderBy ?? null,
    });
    if (found.teams.nodes.length === 0) throw noTeam(key);
    workspace = found.organization.id;
    return found.issues;
  });
  // A list that changes while it is read can show the same issue on two pages.
  const issues = new Map<string, Issue>();
  for (const one of raw) issues.set(one.id, await toIssue(client, one));
  return { workspace, issues: [...issues.values()] };
}

export const unfinished = { state: { type: { nin: FINISHED_TYPES } } };

/** One issue by identifier or UUID, live. */
export async function readIssue(
  client: LinearClient,
  id: string,
): Promise<Issue & { url: string }> {
  const { issue } = await client.query<{ issue: RawIssue & { url: string } }>(gql.ISSUE, { id });
  return { ...(await toIssue(client, issue)), url: issue.url };
}

/** The ids of every label of that name, in any team, so that none is missed. */
export async function labelIds(client: LinearClient, name: string): Promise<string[]> {
  type Raw = RawLabel & { id: string; isGroup: boolean };
  const all = await allPages<Raw>(
    async (after) =>
      (await client.query<{ issueLabels: Page<Raw> }>(gql.LABELS, { after })).issueLabels,
  );
  const ids = all
    .filter((l) => !l.isGroup && labelIs({ name: l.name, group: l.parent?.name ?? null }, name))
    .map((l) => l.id);
  if (ids.length === 0) {
    throw new Failure(`no label "${clean(name, 60)}" in Linear; run devflow linear setup`);
  }
  return ids;
}

const chunks = <T>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );

/** For each of these issues, the issues that block it, in any state. */
export async function readBlockers(
  client: LinearClient,
  ids: string[],
): Promise<Map<string, Blocker[]>> {
  type Node = { id: string; inverseRelations: Page<RawRelation> };
  const blockers = new Map<string, Blocker[]>();
  for (const some of chunks(ids, 50)) {
    const nodes = await allPages<Node>(
      async (after) =>
        (
          await client.query<{ issues: Page<Node> }>(gql.BLOCKERS, {
            filter: { id: { in: some } },
            after,
          })
        ).issues,
    );
    for (const node of nodes) {
      const relations = await rest(node.inverseRelations, async (after) => {
        const found = await client.query<{ issue: { inverseRelations: Page<RawRelation> } }>(
          gql.BLOCKERS_PAGE,
          { id: node.id, after },
        );
        return found.issue.inverseRelations;
      });
      blockers.set(
        node.id,
        relations.filter((r) => r.type === "blocks").map((r) => r.issue),
      );
    }
    if (some.some((id) => !blockers.has(id))) {
      throw new Failure("Linear did not return the blockers of every issue; try again");
    }
  }
  return blockers;
}

/** For every issue with an open `needs-you` issue anywhere below it: those issues. */
export async function readQuestions(
  ctx: Ctx,
  client: LinearClient,
): Promise<Map<string, string[]>> {
  type Node = { id: string; identifier: string; parent: { id: string } | null };
  const needsYou = await labelIds(client, ctx.config.linear.labels.types.needsYou);
  const read = (filter: object, includeArchived: boolean) =>
    allPages<Node>(
      async (after) =>
        (
          await client.query<{ issues: Page<Node> }>(gql.PARENTS, {
            filter,
            after,
            includeArchived,
          })
        ).issues,
    );
  // Any team: a question may be filed elsewhere, below an issue of this one.
  // An archived question is on no list, so it holds nothing up; an archived parent still links.
  const questions = await read(
    { ...unfinished, labels: { some: { id: { in: needsYou } } } },
    false,
  );
  const parentOf = new Map<string, string | null>();
  let found = questions;
  while (found.length > 0) {
    for (const node of found) parentOf.set(node.id, node.parent?.id ?? null);
    const missing = [...new Set(found.flatMap((n) => (n.parent ? [n.parent.id] : [])))].filter(
      (id) => !parentOf.has(id),
    );
    found = [];
    for (const some of chunks(missing, 250)) {
      const parents = await read({ id: { in: some } }, true);
      if (parents.length < some.length) {
        throw new Failure("Linear did not return every issue above a needs-you issue");
      }
      found.push(...parents);
    }
  }
  return questionsBelow(questions, parentOf);
}

/** Every comment of an issue, the newest first. */
export async function readComments(client: LinearClient, id: string): Promise<Comment[]> {
  type Raw = Omit<Comment, "author"> & { user: { displayName: string } | null };
  const raw = await allPages<Raw>(
    async (after) =>
      (await client.query<{ issue: { comments: Page<Raw> } }>(gql.COMMENTS, { id, after })).issue
        .comments,
  );
  return raw
    .map((c) => ({
      id: c.id,
      body: c.body,
      createdAt: c.createdAt,
      author: c.user?.displayName ?? null,
    }))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

// ---------- lists ----------

/** Active work first, so that a list that is cut short still shows it. */
const STATE_TYPES = [
  "started",
  "unstarted",
  "triage",
  "backlog",
  "completed",
  "canceled",
  "duplicate",
];

/** By the type of the state, then the state, then the manual order. */
export function boardOrder(a: Issue, b: Issue): number {
  return (
    STATE_TYPES.indexOf(a.state.type) - STATE_TYPES.indexOf(b.state.type) ||
    a.state.position - b.state.position ||
    a.state.name.localeCompare(b.state.name) ||
    a.sortOrder - b.sortOrder ||
    byIdentifier(a.identifier, b.identifier)
  );
}

const LINE_MAX = 140;

export const labelNames = (issue: Issue) => issue.labels.map((l) => l.name).join(",");

/** `keys` are hidden before anything is cut: a key cut short is no longer known. */
export function boardLine(issue: Issue, keys: Keys = null): string {
  const cut = (text: string, max: number) => clean(text, max, keys);
  const who = issue.assignee === null ? "-" : cut(issue.assignee.name, 20);
  const labels = issue.labels.length === 0 ? "" : ` ${cut(labelNames(issue), 40)}`;
  const state = cut(issue.state.name, 20);
  return cut(`${issue.identifier} [${state}] ${who}${labels} · ${issue.title}`, LINE_MAX);
}

/** At most `limits.listItems` lines, then how many are left. */
export function printList(ctx: Ctx, lines: string[]): void {
  const max = ctx.config.limits.listItems;
  for (const line of lines.slice(0, max)) ctx.out(line);
  if (lines.length > max) ctx.out(answer(`… and ${lines.length - max} more`));
}
