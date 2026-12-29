// A Linear on this computer: real GraphQL over linear-subset.graphql, on 127.0.0.1, holding a World.

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { buildSchema, execute, GraphQLError, parse, validate } from "graphql";
import { compare, type Fields, matches, related } from "./filters.ts";
import { acmeWorld, uid, type World } from "./world.ts";

export type Fault = {
  operation?: string;
  times?: number;
  retryAfterSec?: number;
  kind:
    | "timeout_before"
    | "timeout_after"
    | "drop_after"
    | "http_500"
    | "rate_limit"
    | "graphql_error"
    | "partial"
    | "forbidden"
    | "redirect";
};

export type FakeLinear = {
  url: string;
  world: World;
  requests: {
    operation: string;
    variables: Record<string, unknown>;
    authorization: string | null;
  }[];
  fail(f: Fault): void;
  /** Runs before the next `operation` is answered. A promise holds that answer back. */
  before(operation: string, change: (w: World) => unknown): void;
  close(): Promise<void>;
};

type Row<K extends keyof World> = World[K] extends (infer R)[] ? R : never;
type Issue = Row<"issues">;
type Project = Row<"projects">;
type Label = Row<"labels">;
// biome-ignore lint/suspicious/noExplicitAny: GraphQL arguments, already checked against the schema
type Args = any;

const schema = buildSchema(
  readFileSync(join(import.meta.dirname, "linear-subset.graphql"), "utf8"),
);

const refuse = (message: string, type = "invalid input") =>
  new GraphQLError(message, {
    extensions: { type, code: type.toUpperCase().replaceAll(" ", "_") },
  });

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIORITY = ["No priority", "Urgent", "High", "Medium", "Low"];

/** Everything the queries and mutations answer, read from and written to one world. */
function resolvers(w: World) {
  let made = 0;

  function need<T extends { id: string }>(list: T[], id: string, what: string): T {
    const found = list.find((r) => r.id === id);
    if (!found) throw refuse(`Entity not found: ${what}`);
    return found;
  }
  const maybe = <T extends { id: string }>(list: T[], id: string | null) =>
    list.find((r) => r.id === id) ?? null;
  const identifier = (i: Issue) => `${need(w.teams, i.teamId, "Team").key}-${i.number}`;
  const findIssue = (id: string) => {
    const found = w.issues.find((i) => i.id === id || identifier(i) === id.toUpperCase());
    if (!found) throw refuse("Entity not found: Issue");
    return found;
  };
  const tick = () => {
    w.now = new Date(Date.parse(w.now) + 1000).toISOString();
    return w.now;
  };
  /** The id the caller chose, or a new one. A chosen id can be used once. */
  function newId(list: { id: string }[], given: string | null | undefined): string {
    if (given === null || given === undefined) {
      do made += 1;
      while (list.some((r) => r.id === uid(99, made)));
      return uid(99, made);
    }
    if (!UUID_V4.test(given)) throw refuse("id must be a UUID v4");
    if (list.some((r) => r.id === given)) throw refuse("An entity with this id already exists");
    return given;
  }

  // ---------- filters ----------

  const idName = {
    id: (r: { id: string }, c: never) => compare(r.id, c),
    name: (r: { name: string }, c: never) => compare(r.name, c),
  };
  const teamFields: Fields<Row<"teams">> = { ...idName, key: (t, c) => compare(t.key, c) };
  const userFields: Fields<Row<"users">> = {
    ...idName,
    displayName: (u, c) => compare(u.displayName, c),
  };
  const stateFields: Fields<Row<"states">> = {
    ...idName,
    type: (s, c) => compare(s.type, c),
    team: (s, c) => related(teamFields, maybe(w.teams, s.teamId), c),
  };
  const labelFields: Fields<Label> = {
    ...idName,
    team: (l, c) => related(teamFields, maybe(w.teams, l.teamId), c),
  };
  const statusFields: Fields<Row<"projectStatuses">> = { type: (s, c) => compare(s.type, c) };
  const teamSome: Fields<string[]> = {
    some: (ids, c) => ids.some((id) => matches(teamFields, need(w.teams, id, "Team"), c)),
  };
  const projectFields: Fields<Project> = {
    ...idName,
    status: (p, c) => related(statusFields, maybe(w.projectStatuses, p.statusId), c),
    accessibleTeams: (p, c) => matches(teamSome, p.teamIds, c),
  };
  const milestoneFields: Fields<Row<"milestones">> = {
    ...idName,
    project: (m, c) => related(projectFields, maybe(w.projects, m.projectId), c),
  };
  const labelsOf = (i: Issue) => i.labelIds.map((id) => need(w.labels, id, "IssueLabel"));
  const labelSet: Fields<Label[]> = {
    some: (list, c) => list.some((l) => matches(labelFields, l, c)),
    name: (list, c) => list.some((l) => compare(l.name, c)),
  };
  const issueFields: Fields<Issue> = {
    id: (i, c) => compare(i.id, c),
    number: (i, c) => compare(i.number, c),
    title: (i, c) => compare(i.title, c),
    updatedAt: (i, c) => compare(i.updatedAt, c),
    archivedAt: (i, c) => compare(i.archivedAt, c),
    or: (i, c) => (c as unknown[]).some((one) => matches(issueFields, i, one)),
    team: (i, c) => related(teamFields, maybe(w.teams, i.teamId), c),
    state: (i, c) => related(stateFields, maybe(w.states, i.stateId), c),
    labels: (i, c) => matches(labelSet, labelsOf(i), c),
    assignee: (i, c) => related(userFields, maybe(w.users, i.assigneeId), c),
    parent: (i, c) => related(issueFields, maybe(w.issues, i.parentId), c),
    project: (i, c) => related(projectFields, maybe(w.projects, i.projectId), c),
    projectMilestone: (i, c) =>
      related(milestoneFields, maybe(w.milestones, i.projectMilestoneId), c),
  };
  const commentFields: Fields<Row<"comments">> = {
    id: (r, c) => compare(r.id, c),
    issue: (r, c) => related(issueFields, maybe(w.issues, r.issueId), c),
  };
  const documentFields: Fields<Row<"documents">> = {
    id: (d, c) => compare(d.id, c),
    title: (d, c) => compare(d.title, c),
    project: (d, c) => related(projectFields, maybe(w.projects, d.projectId), c),
    issue: (d, c) => related(issueFields, maybe(w.issues, d.issueId), c),
  };
  const updateFields: Fields<Row<"projectUpdates">> = {
    id: (u, c) => compare(u.id, c),
    project: (u, c) => related(projectFields, maybe(w.projects, u.projectId), c),
  };

  // ---------- lists ----------

  type Listed = { id: string; createdAt?: string; updatedAt?: string; sortOrder?: number };

  function connection<T extends Listed>(
    all: T[],
    args: Args,
    view: (r: T) => object,
    fields: Fields<T> = {},
  ) {
    const first: number = args.first ?? 50;
    if (first < 1 || first > 250) throw refuse("first must be between 1 and 250");
    const by = args.orderBy === "updatedAt" ? "updatedAt" : "createdAt";
    const list = all
      .filter((r) => args.includeArchived || !(r as { archivedAt?: unknown }).archivedAt)
      .filter((r) => matches(fields, r, args.filter))
      // Newest first; Linear's states, teams and users have no date here and keep their order.
      .sort((a, b) => (b[by] ?? "").localeCompare(a[by] ?? ""));
    for (const sort of [...(args.sort ?? [])].reverse()) {
      if (!sort.manual) throw refuse("the fake sorts by manual order only");
      const sign = sort.manual.order === "Descending" ? -1 : 1;
      list.sort((a, b) => sign * ((a.sortOrder ?? 0) - (b.sortOrder ?? 0)));
    }
    let from = 0;
    if (args.after !== null && args.after !== undefined) {
      from = list.findIndex((r) => r.id === args.after) + 1;
      if (from === 0) throw refuse("unknown cursor");
    }
    const page = list.slice(from, from + first);
    return {
      nodes: page.map(view),
      pageInfo: {
        hasNextPage: from + page.length < list.length,
        hasPreviousPage: from > 0,
        startCursor: page[0]?.id ?? null,
        endCursor: page.at(-1)?.id ?? null,
      },
    };
  }

  // ---------- views ----------

  const url = (path: string) => `https://linear.example/${w.workspace.urlKey}/${path}`;

  const userView = (u: Row<"users">) => ({ ...u, app: false, isMe: u.id === w.viewerId });
  const user = (id: string | null) => {
    const found = maybe(w.users, id);
    return found && userView(found);
  };
  const teamView = (t: Row<"teams">): object => ({
    ...t,
    states: (a: Args) =>
      connection(
        w.states.filter((s) => s.teamId === t.id),
        a,
        stateView,
        stateFields,
      ),
    labels: (a: Args) =>
      connection(
        w.labels.filter((l) => l.teamId === t.id),
        a,
        labelView,
        labelFields,
      ),
    projects: (a: Args) =>
      connection(
        w.projects.filter((p) => p.teamIds.includes(t.id)),
        a,
        projectView,
        projectFields,
      ),
    members: (a: Args) => connection(w.users, a, userView),
  });
  const team = (id: string) => () => teamView(need(w.teams, id, "Team"));
  const stateView = (s: Row<"states">): object => ({ ...s, team: team(s.teamId) });
  const labelView = (l: Label): object => ({
    ...l,
    groupType: l.isGroup ? "singleSelect" : null,
    archivedAt: null,
    parent: () => {
      const found = maybe(w.labels, l.parentId);
      return found && labelView(found);
    },
    team: () => (l.teamId === null ? null : teamView(need(w.teams, l.teamId, "Team"))),
    retiredBy: () => user(l.retiredById),
  });
  const statusView = (s: Row<"projectStatuses">) => ({ ...s, color: "#888888", archivedAt: null });
  const issueOrNull = (id: string | null) => {
    const found = maybe(w.issues, id);
    return found && issueView(found);
  };
  const projectOrNull = (id: string | null) => {
    const found = maybe(w.projects, id);
    return found && projectView(found);
  };

  const issueView = (i: Issue): object => ({
    ...i,
    identifier: identifier(i),
    // Linear gives null, not false, for an issue that is not in its trash.
    trashed: i.trashed ? true : null,
    priorityLabel: PRIORITY[i.priority],
    url: url(`issue/${identifier(i)}`),
    branchName: identifier(i).toLowerCase(),
    team: team(i.teamId),
    state: () => stateView(need(w.states, i.stateId, "WorkflowState")),
    assignee: () => user(i.assigneeId),
    creator: () => user(i.creatorId),
    parent: () => issueOrNull(i.parentId),
    project: () => projectOrNull(i.projectId),
    projectMilestone: () => {
      const found = maybe(w.milestones, i.projectMilestoneId);
      return found && milestoneView(found);
    },
    labels: (a: Args) => connection(labelsOf(i), a, labelView, labelFields),
    children: (a: Args) =>
      connection(
        w.issues.filter((c) => c.parentId === i.id),
        a,
        issueView,
        issueFields,
      ),
    comments: (a: Args) =>
      connection(
        w.comments.filter((c) => c.issueId === i.id),
        a,
        commentView,
        commentFields,
      ),
    documents: (a: Args) =>
      connection(
        w.documents.filter((d) => d.issueId === i.id),
        a,
        documentView,
        documentFields,
      ),
    relations: (a: Args) =>
      connection(
        w.relations.filter((r) => r.issueId === i.id),
        a,
        relationView,
      ),
    inverseRelations: (a: Args) =>
      connection(
        w.relations.filter((r) => r.relatedIssueId === i.id),
        a,
        relationView,
      ),
  });
  const relationView = (r: Row<"relations">): object => ({
    ...r,
    issue: () => issueView(need(w.issues, r.issueId, "Issue")),
    relatedIssue: () => issueView(need(w.issues, r.relatedIssueId, "Issue")),
  });
  const commentView = (c: Row<"comments">): object => ({
    ...c,
    editedAt: null,
    url: url(`comment/${c.id}`),
    user: () => user(c.userId),
    issue: () => issueOrNull(c.issueId),
    parent: () => {
      const found = maybe(w.comments, c.parentId);
      return found && commentView(found);
    },
  });
  const documentView = (d: Row<"documents">): object => ({
    ...d,
    slugId: d.id.slice(-12),
    url: url(`document/${d.id}`),
    creator: () => user(d.creatorId),
    updatedBy: () => user(d.creatorId),
    project: () => projectOrNull(d.projectId),
    issue: () => issueOrNull(d.issueId),
  });
  const projectView = (p: Project): object => ({
    ...p,
    slugId: p.id.slice(-12),
    url: url(`project/${p.id}`),
    health: () => w.projectUpdates.filter((u) => u.projectId === p.id).at(-1)?.health ?? null,
    startedAt: null,
    canceledAt: null,
    lead: null,
    status: () => statusView(need(w.projectStatuses, p.statusId, "ProjectStatus")),
    teams: (a: Args) =>
      connection(
        w.teams.filter((t) => p.teamIds.includes(t.id)),
        a,
        teamView,
        teamFields,
      ),
    projectMilestones: (a: Args) =>
      connection(
        w.milestones.filter((m) => m.projectId === p.id),
        a,
        milestoneView,
        milestoneFields,
      ),
    documents: (a: Args) =>
      connection(
        w.documents.filter((d) => d.projectId === p.id),
        a,
        documentView,
        documentFields,
      ),
    issues: (a: Args) =>
      connection(
        w.issues.filter((i) => i.projectId === p.id),
        a,
        issueView,
        issueFields,
      ),
    projectUpdates: (a: Args) =>
      connection(
        w.projectUpdates.filter((u) => u.projectId === p.id),
        a,
        updateView,
      ),
  });
  const milestoneView = (m: Row<"milestones">): object => ({
    ...m,
    project: () => projectView(need(w.projects, m.projectId, "Project")),
    issues: (a: Args) =>
      connection(
        w.issues.filter((i) => i.projectMilestoneId === m.id),
        a,
        issueView,
        issueFields,
      ),
  });
  const updateView = (u: Row<"projectUpdates">): object => ({
    ...u,
    url: url(`update/${u.id}`),
    user: () => user(u.userId),
    project: () => projectView(need(w.projects, u.projectId, "Project")),
  });

  // ---------- writes ----------

  const done = (name: string, value: object) => ({ success: true, lastSyncId: 1, [name]: value });

  /** Linear's rules for the labels of one issue; `added` are the ones that were not on it. */
  function checkLabels(teamId: string, ids: string[], added: string[]): void {
    const groups = new Set<string>();
    for (const id of ids) {
      const label = need(w.labels, id, "IssueLabel");
      if (label.isGroup) throw refuse("a label group cannot be applied");
      if (label.teamId !== null && label.teamId !== teamId) throw refuse("label of another team");
      if (added.includes(id) && label.retired) throw refuse("the label is retired");
      if (label.parentId !== null) {
        if (groups.has(label.parentId)) throw refuse("one label per group");
        groups.add(label.parentId);
      }
    }
  }

  /** The parts an issue's create and update share. Refuses before anything is changed. */
  function checkIssue(next: Issue): void {
    if (need(w.states, next.stateId, "WorkflowState").teamId !== next.teamId) {
      throw refuse("state of another team");
    }
    if (next.title.trim() === "") throw refuse("title must not be empty");
    if (next.priority < 0 || next.priority > 4) throw refuse("priority must be between 0 and 4");
    if (next.assigneeId !== null) need(w.users, next.assigneeId, "User");
    if (next.parentId !== null) {
      if (next.parentId === next.id) throw refuse("an issue cannot be its own parent");
      need(w.issues, next.parentId, "Issue");
    }
    if (next.projectId !== null) need(w.projects, next.projectId, "Project");
    if (next.projectMilestoneId !== null) {
      const milestone = need(w.milestones, next.projectMilestoneId, "ProjectMilestone");
      if (milestone.projectId !== next.projectId) throw refuse("milestone of another project");
    }
  }

  /** Set the dates that follow from the state. */
  function stamp(issue: Issue, at: string): void {
    const type = need(w.states, issue.stateId, "WorkflowState").type;
    issue.startedAt = type === "started" ? (issue.startedAt ?? at) : issue.startedAt;
    issue.completedAt = type === "completed" ? (issue.completedAt ?? at) : null;
    issue.canceledAt = type === "canceled" ? (issue.canceledAt ?? at) : null;
  }

  /** The values of `input` that are there and not null. */
  const given = <T extends object>(input: T) =>
    Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null && v !== undefined));

  return {
    viewer: () => userView(need(w.users, w.viewerId, "User")),
    organization: () => w.workspace,
    team: ({ id }: Args) => teamView(need(w.teams, id, "Team")),
    teams: (a: Args) => connection(w.teams, a, teamView, teamFields),
    users: (a: Args) => connection(w.users, a, userView, userFields),
    workflowStates: (a: Args) => connection(w.states, a, stateView, stateFields),
    issues: (a: Args) => connection(w.issues, a, issueView, issueFields),
    issue: ({ id }: Args) => issueView(findIssue(id)),
    comments: (a: Args) => connection(w.comments, a, commentView, commentFields),
    documents: (a: Args) => connection(w.documents, a, documentView, documentFields),
    document: ({ id }: Args) => documentView(need(w.documents, id, "Document")),
    projects: (a: Args) => connection(w.projects, a, projectView, projectFields),
    project: ({ id }: Args) => projectView(need(w.projects, id, "Project")),
    projectMilestones: (a: Args) => connection(w.milestones, a, milestoneView, milestoneFields),
    projectUpdates: (a: Args) => connection(w.projectUpdates, a, updateView, updateFields),
    projectStatuses: (a: Args) => connection(w.projectStatuses, a, statusView),
    issueLabels: (a: Args) => connection(w.labels, a, labelView, labelFields),
    issueRelations: (a: Args) => connection(w.relations, a, relationView),

    issueCreate({ input }: Args) {
      const { teamId } = input;
      need(w.teams, teamId, "Team");
      const stateId =
        input.stateId ?? w.states.find((s) => s.teamId === teamId && s.type === "backlog")?.id;
      const peers = w.issues.filter((i) => i.stateId === stateId).map((i) => i.sortOrder);
      // Linear puts a new issue first in its status, unless told to keep the order sent.
      const keep = input.preserveSortOrderOnCreate && typeof input.sortOrder === "number";
      const at = w.now;
      const issue: Issue = {
        id: newId(w.issues, input.id),
        teamId,
        number:
          Math.max(0, ...w.issues.filter((i) => i.teamId === teamId).map((i) => i.number)) + 1,
        title: input.title ?? "",
        description: input.description ?? null,
        priority: input.priority ?? 0,
        estimate: input.estimate ?? null,
        sortOrder: keep ? input.sortOrder : Math.min(0, ...peers) - 1,
        stateId,
        assigneeId: input.assigneeId ?? null,
        creatorId: w.viewerId,
        labelIds: [...new Set<string>(input.labelIds ?? [])],
        parentId: input.parentId ?? null,
        projectId: input.projectId ?? null,
        projectMilestoneId: input.projectMilestoneId ?? null,
        createdAt: at,
        updatedAt: at,
        startedAt: null,
        completedAt: null,
        canceledAt: null,
        archivedAt: null,
        trashed: false,
      };
      checkIssue(issue);
      checkLabels(teamId, issue.labelIds, issue.labelIds);
      issue.createdAt = issue.updatedAt = tick();
      stamp(issue, issue.createdAt);
      w.issues.push(issue);
      return done("issue", issueView(issue));
    },

    issueUpdate({ id, input }: Args) {
      const issue = findIssue(id);
      const { labelIds, addedLabelIds, removedLabelIds, assigneeId, projectId, ...rest } = input;
      const { parentId, projectMilestoneId, ...values } = rest;
      if (labelIds && (addedLabelIds || removedLabelIds)) {
        throw refuse("labelIds cannot be used with addedLabelIds or removedLabelIds");
      }
      const labels = new Set<string>(labelIds ?? issue.labelIds);
      for (const l of removedLabelIds ?? []) labels.delete(l);
      for (const l of addedLabelIds ?? []) labels.add(l);
      const next: Issue = { ...issue, ...given(values), labelIds: [...labels] };
      // For these, null takes the value away.
      if (assigneeId !== undefined) next.assigneeId = assigneeId;
      if (parentId !== undefined) next.parentId = parentId;
      if (projectId !== undefined) next.projectId = projectId;
      if (projectMilestoneId !== undefined) next.projectMilestoneId = projectMilestoneId;
      checkIssue(next);
      checkLabels(
        next.teamId,
        next.labelIds,
        next.labelIds.filter((l) => !issue.labelIds.includes(l)),
      );
      next.updatedAt = tick();
      stamp(next, next.updatedAt);
      Object.assign(issue, next);
      return done("issue", issueView(issue));
    },

    commentCreate({ input }: Args) {
      if (!input.body?.trim()) throw refuse("body must not be empty");
      const issue = need(w.issues, findIssue(input.issueId ?? "").id, "Issue");
      if (input.parentId) need(w.comments, input.parentId, "Comment");
      const id = newId(w.comments, input.id);
      const at = tick();
      const comment = {
        id,
        body: input.body,
        issueId: issue.id,
        parentId: input.parentId ?? null,
        userId: w.viewerId,
        createdAt: at,
        updatedAt: at,
      };
      w.comments.push(comment);
      if (w.behaviour.commentBumps) issue.updatedAt = at;
      return done("comment", commentView(comment));
    },

    issueRelationCreate({ input }: Args) {
      const issue = findIssue(input.issueId);
      const other = findIssue(input.relatedIssueId);
      if (issue.id === other.id) throw refuse("an issue cannot relate to itself");
      if (issue.trashed || other.trashed) throw refuse("Could not modify trashed issue");
      const id = newId(w.relations, input.id);
      const at = tick();
      const relation = {
        id,
        type: input.type,
        issueId: issue.id,
        relatedIssueId: other.id,
        createdAt: at,
        updatedAt: at,
      };
      w.relations.push(relation);
      if (w.behaviour.relationBumps) issue.updatedAt = other.updatedAt = at;
      return done("issueRelation", relationView(relation));
    },

    documentCreate({ input }: Args) {
      if (!input.projectId && !input.issueId)
        throw refuse("a document needs a project or an issue");
      if (input.projectId) need(w.projects, input.projectId, "Project");
      const issueId = input.issueId ? findIssue(input.issueId).id : null;
      const id = newId(w.documents, input.id);
      const at = tick();
      const document = {
        id,
        title: input.title,
        content: input.content ?? "",
        projectId: input.projectId ?? null,
        issueId,
        creatorId: w.viewerId,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
      };
      w.documents.push(document);
      return done("document", documentView(document));
    },

    documentUpdate({ id, input }: Args) {
      const document = need(w.documents, id, "Document");
      const { content, ...values } = input;
      if (values.projectId) need(w.projects, values.projectId, "Project");
      if (values.issueId) values.issueId = findIssue(values.issueId).id;
      Object.assign(document, given(values), { updatedAt: tick() });
      // An empty text leaves the text as it is.
      if (content) document.content = content;
      return done("document", documentView(document));
    },

    issueLabelCreate({ input }: Args) {
      const teamId: string | null = input.teamId ?? null;
      if (teamId !== null) need(w.teams, teamId, "Team");
      const parentId: string | null = input.parentId ?? null;
      if (parentId !== null && !need(w.labels, parentId, "IssueLabel").isGroup) {
        throw refuse("the parent label is not a group");
      }
      const same = (l: Label) =>
        l.teamId === teamId &&
        l.parentId === parentId &&
        l.name.toLowerCase() === input.name.toLowerCase();
      if (w.labels.some(same)) throw refuse("a label of this name already exists");
      const label: Label = {
        id: newId(w.labels, input.id),
        name: input.name,
        color: input.color ?? "#888888",
        description: input.description ?? null,
        teamId,
        parentId,
        isGroup: input.isGroup ?? false,
        retired: false,
        retiredById: null,
        createdAt: tick(),
      };
      w.labels.push(label);
      return done("issueLabel", labelView(label));
    },

    projectCreate({ input }: Args) {
      if (input.teamIds.length === 0) throw refuse("a project needs a team");
      for (const id of input.teamIds) need(w.teams, id, "Team");
      const statusId =
        input.statusId ?? w.projectStatuses.find((s) => s.type === "backlog")?.id ?? "";
      need(w.projectStatuses, statusId, "ProjectStatus");
      const id = newId(w.projects, input.id);
      const at = tick();
      const project: Project = {
        id,
        name: input.name,
        description: input.description ?? "",
        content: input.content ?? null,
        statusId,
        teamIds: input.teamIds,
        sortOrder: input.sortOrder ?? Math.max(0, ...w.projects.map((p) => p.sortOrder)) + 1,
        startDate: input.startDate ?? null,
        targetDate: input.targetDate ?? null,
        createdAt: at,
        updatedAt: at,
        completedAt: null,
        archivedAt: null,
      };
      w.projects.push(project);
      return done("project", projectView(project));
    },

    projectUpdate({ id, input }: Args) {
      const project = need(w.projects, id, "Project");
      const at = tick();
      const next: Project = { ...project, ...given(input), updatedAt: at };
      const status = need(w.projectStatuses, next.statusId, "ProjectStatus");
      if (input.statusId && status.type === "completed") next.completedAt ??= at;
      Object.assign(project, next);
      return done("project", projectView(project));
    },

    projectUpdateCreate({ input }: Args) {
      need(w.projects, input.projectId, "Project");
      const id = newId(w.projectUpdates, input.id);
      const at = tick();
      const update = {
        id,
        projectId: input.projectId,
        body: input.body ?? "",
        health: input.health ?? "onTrack",
        userId: w.viewerId,
        createdAt: at,
        updatedAt: at,
      };
      w.projectUpdates.push(update);
      return done("projectUpdate", updateView(update));
    },

    projectMilestoneCreate({ input }: Args) {
      need(w.projects, input.projectId, "Project");
      const id = newId(w.milestones, input.id);
      const at = tick();
      const peers = w.milestones.filter((m) => m.projectId === input.projectId);
      const milestone = {
        id,
        projectId: input.projectId,
        name: input.name,
        description: input.description ?? null,
        sortOrder: input.sortOrder ?? Math.max(0, ...peers.map((m) => m.sortOrder)) + 1,
        targetDate: input.targetDate ?? null,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
      };
      w.milestones.push(milestone);
      return done("projectMilestone", milestoneView(milestone));
    },
  };
}

function send(res: ServerResponse, status: number, body: unknown, headers = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

const error = (message: string, type: string, code = type.toUpperCase().replaceAll(" ", "_")) => ({
  errors: [{ message, extensions: { type, code } }],
});

export async function startFakeLinear(world: World = acmeWorld()): Promise<FakeLinear> {
  const root = resolvers(world);
  const faults: Fault[] = [];
  const hooks: { operation: string; change: (w: World) => unknown }[] = [];

  function takeFault(operation: string): Fault | undefined {
    const at = faults.findIndex((f) => f.operation === undefined || f.operation === operation);
    const fault = faults[at];
    if (fault) {
      fault.times = (fault.times ?? 1) - 1;
      if (fault.times <= 0) faults.splice(at, 1);
    }
    return fault;
  }

  async function run(query: string, variables: Record<string, unknown>, operationName: string) {
    try {
      const document = parse(query);
      const invalid = validate(schema, document);
      if (invalid.length > 0) {
        return { errors: invalid.map((e) => ({ message: e.message, extensions: {} })) };
      }
      const result = await execute({
        schema,
        document,
        rootValue: root,
        variableValues: variables,
        operationName,
      });
      return JSON.parse(JSON.stringify(result)) as { data?: unknown; errors?: unknown[] };
    } catch (e) {
      return { errors: [{ message: (e as Error).message, extensions: {} }] };
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse, text: string): Promise<void> {
    let body: { query?: string; variables?: Record<string, unknown>; operationName?: string };
    try {
      body = JSON.parse(text);
    } catch {
      return send(res, 400, error("the body is not JSON", "graphql error"));
    }
    const operation = body.operationName ?? "";
    const variables = body.variables ?? {};
    const authorization = req.headers.authorization ?? null;
    fake.requests.push({ operation, variables, authorization });
    if (req.method !== "POST" || !body.query || !operation) {
      return send(res, 400, error("POST a query and its operationName", "graphql error"));
    }
    // A personal key goes into the header as it is.
    if (authorization === null || /^bearer /i.test(authorization)) {
      return send(res, 401, error("Authentication required", "authentication error"));
    }
    for (let at = hooks.findIndex((h) => h.operation === operation); at >= 0; ) {
      const [hook] = hooks.splice(at, 1);
      await hook?.change(world);
      at = hooks.findIndex((h) => h.operation === operation);
    }

    const fault = takeFault(operation);
    switch (fault?.kind) {
      case "timeout_before":
        return;
      case "http_500":
        return send(res, 500, error("Internal server error", "internal error"));
      case "rate_limit": {
        const headers =
          fault.retryAfterSec === undefined ? {} : { "Retry-After": String(fault.retryAfterSec) };
        return send(res, 429, error("Rate limit exceeded", "ratelimited", "RATELIMITED"), headers);
      }
      case "graphql_error":
        return send(res, 200, error("The fake was told to refuse this", "invalid input"));
      case "forbidden":
        return send(res, 403, error("You do not have permission", "forbidden"));
      case "redirect":
        res.writeHead(302, { Location: "http://127.0.0.1:1/elsewhere" });
        res.end();
        return;
    }

    const result = await run(body.query, variables, operation);
    if (fault?.kind === "timeout_after") return;
    if (fault?.kind === "drop_after") {
      req.socket.destroy();
      return;
    }
    if (fault?.kind === "partial") {
      const extra = error("Part of the answer is missing", "invalid input").errors;
      return send(res, 200, { data: result.data, errors: [...(result.errors ?? []), ...extra] });
    }
    send(res, result.data === undefined ? 400 : 200, result);
  }

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      handle(req, res, Buffer.concat(chunks).toString("utf8")).catch((e: Error) => {
        send(res, 500, error(`the fake broke: ${e.message}`, "internal error"));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const fake: FakeLinear = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`,
    world,
    requests: [],
    fail: (f) => void faults.push({ ...f }),
    before: (operation, change) => void hooks.push({ operation, change }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return fake;
}
