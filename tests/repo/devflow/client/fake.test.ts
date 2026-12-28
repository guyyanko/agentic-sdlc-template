import { existsSync } from "node:fs";
import { type AddressInfo, Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient, LinearError } from "../../../../scripts/devflow/linear/client.ts";
import { compare, matches } from "../fake/filters.ts";
import {
  acmeWorld,
  cleanup,
  type FakeLinear,
  type Main,
  makeProject,
  runCli,
  startFakeLinear,
  uid,
  type World,
} from "../fake/index.ts";

const KEY = "test-key-not-real";
const fakes: FakeLinear[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((f) => f.close()));
  cleanup();
});

/** The client's limit is long: only a test about a timeout gives a shorter one. */
async function start(world: World = acmeWorld(), timeoutMs = 5000) {
  const fake = await startFakeLinear(world);
  fakes.push(fake);
  const client = createClient({ key: KEY, url: fake.url, timeoutMs, maxWaitSec: 0 });
  return { fake, world, client };
}

type Node = Record<string, never>;
type Connection<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Client = Awaited<ReturnType<typeof start>>["client"];

/** The identifiers of one `issues` query. */
async function issues(client: Client, args: string, vars: object = {}) {
  const head = Object.keys(vars).length > 0 ? "($filter: IssueFilter)" : "";
  const answer = await client.query<{ issues: Connection<{ identifier: string }> }>(
    `query Find${head} { issues(${args}) { nodes { identifier } pageInfo { hasNextPage endCursor } } }`,
    vars,
  );
  return answer.issues.nodes.map((n) => n.identifier);
}

const where = (client: Client, filter: object) =>
  issues(client, "filter: $filter, sort: [{ manual: { order: Ascending } }]", { filter });

const CREATE =
  "mutation New($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier sortOrder state { name } } } }";
const UPDATE =
  "mutation Change($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { issue { labelIds } } }";
type Created = {
  issueCreate: {
    issue: { id: string; identifier: string; sortOrder: number; state: { name: string } };
  };
};
const input = (change: object = {}) => ({ input: { teamId: uid(1, 1), title: "New", ...change } });

describe("acmeWorld", () => {
  it("has M1 in this manual order, which is not the order of the array of milestones", () => {
    const w = acmeWorld();
    const key = (id: string) => `ACME-${w.issues.find((i) => i.id === id)?.number}`;
    const m1 = w.issues
      .filter((i) => i.projectMilestoneId === uid(7, 2))
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(m1.map((i) => key(i.id))).toEqual(
      "ACME-10 ACME-11 ACME-12 ACME-13 ACME-14 ACME-15".split(" "),
    );
    const assignee = (n: number) => w.issues.find((i) => i.number === n)?.assigneeId;
    expect([10, 11, 14].map(assignee)).toEqual([null, null, null]);
    expect([12, 13, 15].map(assignee)).toEqual([uid(2, 3), uid(2, 1), uid(2, 2)]);
    expect(w.issues.find((i) => i.number === 13)?.stateId).toBe(uid(3, 3));
    expect(w.relations).toMatchObject([
      { type: "blocks", issueId: uid(8, 3), relatedIssueId: uid(8, 10) },
    ]);
    expect(w.issues.find((i) => i.number === 3)?.stateId).toBe(uid(3, 3));
    expect(w.issues.find((i) => i.number === 20)).toMatchObject({
      parentId: uid(8, 11),
      stateId: uid(3, 2),
      labelIds: [uid(4, 3)],
    });
    expect(w.issues.filter((i) => i.projectMilestoneId === uid(7, 3)).map((i) => i.number)).toEqual(
      [16],
    );
    const done = w.issues.filter((i) => i.projectMilestoneId === uid(7, 1));
    expect(done.every((i) => i.stateId === uid(3, 5))).toBe(true);
    // M2's issue sorts before every issue of M1, whatever its number.
    expect(w.issues.find((i) => i.number === 16)?.sortOrder).toBeLessThan(100);
  });

  it("has the two adas as me, the key ada's, and Lagoon planned before Harbor", () => {
    const w = acmeWorld();
    expect(w.workspace.urlKey).toBe("acme");
    expect(w.viewerId).toBe(uid(2, 1));
    expect(w.me).toEqual([uid(2, 1), uid(2, 2)]);
    const projects = [...w.projects].sort((a, b) => a.sortOrder - b.sortOrder);
    expect(
      projects.map((p) => [p.name, w.projectStatuses.find((s) => s.id === p.statusId)?.type]),
    ).toEqual([
      ["Lagoon", "planned"],
      ["Harbor", "started"],
    ]);
    const milestones = [...w.milestones].sort((a, b) => a.sortOrder - b.sortOrder);
    expect(milestones.map((m) => m.name)).toEqual(["M0", "M1", "M2"]);
  });
});

describe("runCli", () => {
  const spy =
    (seen: NodeJS.ProcessEnv[]): Main =>
    async (argv, io) => {
      seen.push(io.env);
      io.out(`args ${argv.join(" ")}`);
      io.err("note");
      return 3;
    };

  it("passes on nothing of this computer's environment", async () => {
    const before = process.env.DEVFLOW_LINEAR_KEY;
    process.env.DEVFLOW_LINEAR_KEY = "set-outside";
    try {
      const seen: NodeJS.ProcessEnv[] = [];
      const project = makeProject();
      await runCli(spy(seen), [], project);
      expect(seen[0]?.DEVFLOW_LINEAR_KEY).toBeUndefined();
      expect(Object.keys(seen[0] as object).sort()).toEqual(
        ["DEVFLOW_LINEAR_URL", "HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME"].sort(),
      );
      expect(seen[0]?.HOME).toBe(project.home);
    } finally {
      if (before === undefined) delete process.env.DEVFLOW_LINEAR_KEY;
      else process.env.DEVFLOW_LINEAR_KEY = before;
    }
  });

  it("returns the code and both streams, and passes on the extra variables", async () => {
    const seen: NodeJS.ProcessEnv[] = [];
    const result = await runCli(spy(seen), ["a", "b"], {
      ...makeProject(),
      env: { DEVFLOW_ME: "m" },
    });
    expect(result).toEqual({ code: 3, out: "args a b\n", err: "note\n" });
    expect(seen[0]?.DEVFLOW_ME).toBe("m");
  });

  it("gives the fake's address, and a test cannot set another", async () => {
    const { fake } = await start();
    const seen: NodeJS.ProcessEnv[] = [];
    const env = { DEVFLOW_LINEAR_URL: "https://api.linear.app/graphql" };
    await runCli(spy(seen), [], { ...makeProject(), fake, env });
    await runCli(spy(seen), [], { ...makeProject(), env });
    expect(seen[0]?.DEVFLOW_LINEAR_URL).toBe(fake.url);
    const closed = seen[1]?.DEVFLOW_LINEAR_URL as string;
    expect(closed).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/graphql$/);
    const nobody = createClient({ key: KEY, url: closed, timeoutMs: 5000, maxWaitSec: 0 });
    await expect(nobody.query("query A { viewer { id } }")).rejects.toMatchObject({
      kind: "unreachable",
    });
  });

  it("makeProject writes the settings it is given, and cleanup removes the folders", () => {
    const { cwd, home } = makeProject({ config: { version: 9 } });
    expect(existsSync(join(cwd, "devflow.config.json"))).toBe(true);
    cleanup();
    expect([existsSync(cwd), existsSync(home)]).toEqual([false, false]);
  });
});

describe("the fake's lists", () => {
  const many = () => {
    const w = acmeWorld();
    const like = w.issues[0] as World["issues"][number];
    for (let n = 100; n < 400; n++)
      w.issues.push({ ...like, id: uid(80, n), number: n, sortOrder: n + 1000 });
    return w;
  };

  it("is bound to 127.0.0.1 only", async () => {
    const listen = vi.spyOn(Server.prototype, "listen");
    try {
      const { fake } = await start();
      const bound = (listen.mock.contexts[0] as Server).address() as AddressInfo;
      expect(bound.address).toBe("127.0.0.1");
      expect(fake.url).toBe(`http://127.0.0.1:${bound.port}/graphql`);
    } finally {
      listen.mockRestore();
    }
  });

  it("give 50 by default, at most 250, and go on after a cursor", async () => {
    const { client } = await start(many());
    expect(await issues(client, "orderBy: createdAt")).toHaveLength(50);
    expect(await issues(client, "first: 250")).toHaveLength(250);
    await expect(issues(client, "first: 251")).rejects.toThrow("between 1 and 250");
    await expect(issues(client, 'after: "nowhere"')).rejects.toThrow("unknown cursor");
    const page = (after: string) =>
      client.query<{ issues: Connection<Node> }>(
        `query P { issues(first: 200${after}) { nodes { identifier } pageInfo { hasNextPage endCursor } } }`,
      );
    const first = (await page("")).issues;
    const second = (await page(`, after: "${first.pageInfo.endCursor}"`)).issues;
    expect(first.pageInfo.hasNextPage).toBe(true);
    expect(second.pageInfo.hasNextPage).toBe(false);
    expect(new Set([...first.nodes, ...second.nodes].map((n) => n.identifier)).size).toBe(311);
  });

  it("put the newest first by createdAt or updatedAt, and follow the manual order", async () => {
    const world = acmeWorld();
    const set = (n: number, change: object) =>
      Object.assign(world.issues.find((i) => i.number === n) as object, change);
    set(12, { updatedAt: "2026-01-09T00:00:00.000Z" });
    set(14, { createdAt: "2026-01-08T00:00:00.000Z" });
    const { client } = await start(world);
    expect((await issues(client, "orderBy: updatedAt"))[0]).toBe("ACME-12");
    expect((await issues(client, "orderBy: createdAt"))[0]).toBe("ACME-14");
    const up = await issues(client, "sort: [{ manual: { order: Ascending } }]");
    expect(up.slice(0, 4)).toEqual(["ACME-1", "ACME-2", "ACME-20", "ACME-16"]);
    const down = await issues(client, "sort: [{ manual: { order: Descending } }]");
    expect(down).toEqual([...up].reverse());
  });

  it("leave out archived records unless asked", async () => {
    const world = acmeWorld();
    (world.issues[0] as World["issues"][number]).archivedAt = "2026-01-06T00:00:00.000Z";
    const { client } = await start(world);
    expect(await issues(client, "first: 50")).not.toContain("ACME-1");
    expect(await issues(client, "includeArchived: true")).toContain("ACME-1");
  });

  it.each([
    ["id in", { id: { in: [uid(8, 1), uid(8, 2)] } }, "1 2"],
    ["team", { team: { key: { eq: "NONE" } } }, ""],
    ["state.type", { state: { type: { in: ["started"] } } }, "13 3"],
    ["state.name nin", { state: { name: { nin: ["Todo", "Done"] } } }, "13 3"],
    ["labels.some.name", { labels: { some: { name: { eq: "needs-you" } } } }, "20"],
    ["labels.name", { labels: { name: { eq: "needs-you" } } }, "20"],
    ["assignee id", { assignee: { id: { in: [uid(2, 3)] } } }, "12 3"],
    ["project null", { project: { null: true } }, ""],
    ["project name", { project: { name: { eq: "Lagoon" } } }, ""],
    ["milestone id", { projectMilestone: { id: { eq: uid(7, 3) } } }, "16"],
    ["milestone null", { projectMilestone: { null: true } }, "20 3"],
    ["parent", { parent: { id: { eq: uid(8, 11) } } }, "20"],
    ["title", { title: { eq: "Made-up work 14" } }, "14"],
    ["updatedAt.gte", { updatedAt: { gte: "2026-01-06T00:00:00.000Z" } }, ""],
    ["two together", { assignee: { null: false }, state: { type: { eq: "unstarted" } } }, "12 15"],
  ])("filter by %s", async (_name, filter, numbers) => {
    const { client } = await start();
    const wanted = numbers === "" ? [] : numbers.split(" ").map((n) => `ACME-${n}`);
    expect((await where(client, filter)).sort()).toEqual(wanted.sort());
  });

  it("refuse a filter or comparator they do not know, never ignoring it", async () => {
    const { client } = await start();
    await expect(where(client, { priority: { eq: 1 } })).rejects.toMatchObject({
      kind: "rejected",
    });
    await expect(where(client, { title: { contains: "x" } })).rejects.toMatchObject({
      kind: "rejected",
    });
    await expect(where(client, { title: {} })).rejects.toThrow("empty filter");
    await expect(where(client, { title: { eq: null } })).rejects.toThrow("null filter");
    expect(() => matches({}, {}, { nope: { eq: 1 } })).toThrow("unknown filter nope");
    expect(() => compare("a", { like: "a" })).toThrow("unknown comparator like");
  });

  it("find one issue by identifier or UUID, and fail when there is none", async () => {
    const { client } = await start();
    const one = (id: string) =>
      client.query<{ issue: { identifier: string } }>(
        `query One { issue(id: "${id}") { identifier } }`,
      );
    expect((await one("ACME-14")).issue.identifier).toBe("ACME-14");
    expect((await one(uid(8, 14))).issue.identifier).toBe("ACME-14");
    await expect(one("ACME-999")).rejects.toThrow("Entity not found: Issue");
  });
});

/** acmeWorld with a second record beside every kind, so that an ignored filter shows. */
function pairs(): World {
  const w = acmeWorld();
  const at = "2026-01-06T00:00:00.000Z";
  const state = w.states[0] as World["states"][number];
  const label = w.labels[0] as World["labels"][number];
  const milestone = w.milestones[0] as World["milestones"][number];
  w.teams.push({ id: uid(1, 2), key: "OTHER", name: "Other" });
  w.states.push({ ...state, id: uid(3, 90), teamId: uid(1, 2), name: "Elsewhere", type: "triage" });
  w.labels.push({ ...label, id: uid(4, 90), name: "everywhere", teamId: null });
  w.milestones.push({ ...milestone, id: uid(7, 9), projectId: uid(6, 2), name: "L1" });
  (w.projects[1] as World["projects"][number]).teamIds = [uid(1, 2)];
  for (const [n, issue, project] of [
    [1, 14, 1],
    [2, 15, 2],
  ] as const) {
    const made = { createdAt: at, updatedAt: at };
    w.comments.push({
      ...made,
      id: uid(20, n),
      body: `c${n}`,
      issueId: uid(8, issue),
      parentId: null,
      userId: uid(2, 1),
    });
    w.documents.push({
      ...made,
      id: uid(21, n),
      title: `d${n}`,
      content: "",
      projectId: uid(6, project),
      issueId: uid(8, issue),
      creatorId: uid(2, 1),
      archivedAt: null,
    });
    w.projectUpdates.push({
      ...made,
      id: uid(22, n),
      projectId: uid(6, project),
      body: `u${n}`,
      health: "onTrack",
      userId: uid(2, 1),
    });
  }
  return w;
}

/** The ids in one list, sorted; `path` leads from the answer's root to the list. */
async function idsIn(client: Client, selection: string, path: string): Promise<string[]> {
  let at: unknown = await client.query(`query L { ${selection} }`);
  for (const key of path.split(".")) at = (at as Record<string, unknown>)[key];
  return (at as { nodes: { id: string }[] }).nodes.map((n) => n.id).sort();
}

describe("a list under a record", () => {
  it.each([
    ['issue(id: "ACME-11") { children { nodes { id } } }', "issue.children", [uid(8, 20)]],
    ['issue(id: "ACME-12") { children { nodes { id } } }', "issue.children", []],
    ['issue(id: "ACME-14") { comments { nodes { id } } }', "issue.comments", [uid(20, 1)]],
    ['issue(id: "ACME-15") { documents { nodes { id } } }', "issue.documents", [uid(21, 2)]],
    ['issue(id: "ACME-20") { labels { nodes { id } } }', "issue.labels", [uid(4, 3)]],
    // ACME-3 blocks ACME-10.
    ['issue(id: "ACME-3") { relations { nodes { id } } }', "issue.relations", [uid(9, 1)]],
    ['issue(id: "ACME-10") { relations { nodes { id } } }', "issue.relations", []],
    [
      'issue(id: "ACME-10") { inverseRelations { nodes { id } } }',
      "issue.inverseRelations",
      [uid(9, 1)],
    ],
    ['issue(id: "ACME-3") { inverseRelations { nodes { id } } }', "issue.inverseRelations", []],
    [
      `project(id: "${uid(6, 2)}") { projectMilestones { nodes { id } } }`,
      "project.projectMilestones",
      [uid(7, 9)],
    ],
    [
      `project(id: "${uid(6, 2)}") { documents { nodes { id } } }`,
      "project.documents",
      [uid(21, 2)],
    ],
    [`project(id: "${uid(6, 2)}") { issues { nodes { id } } }`, "project.issues", []],
    [
      `project(id: "${uid(6, 2)}") { projectUpdates { nodes { id } } }`,
      "project.projectUpdates",
      [uid(22, 2)],
    ],
    [`project(id: "${uid(6, 2)}") { teams { nodes { id } } }`, "project.teams", [uid(1, 2)]],
    [`team(id: "${uid(1, 2)}") { states { nodes { id } } }`, "team.states", [uid(3, 90)]],
    [`team(id: "${uid(1, 2)}") { labels { nodes { id } } }`, "team.labels", []],
    [`team(id: "${uid(1, 2)}") { projects { nodes { id } } }`, "team.projects", [uid(6, 2)]],
  ])("holds only its own: %s", async (selection, path, ids) => {
    const { client } = await start(pairs());
    expect(await idsIn(client, selection, path)).toEqual(ids);
  });

  it("holds only its own issues: a milestone's", async () => {
    const { client } = await start(pairs());
    const answer = await client.query<{
      projectMilestones: { nodes: { issues: Connection<{ id: string }> }[] };
    }>(
      `query M { projectMilestones(filter: { id: { eq: "${uid(7, 3)}" } }) { nodes { issues { nodes { id } } } } }`,
    );
    expect(answer.projectMilestones.nodes[0]?.issues.nodes).toEqual([{ id: uid(8, 16) }]);
  });

  it("takes a project's health from its own latest update", async () => {
    const world = pairs();
    (world.projectUpdates[1] as World["projectUpdates"][number]).health = "offTrack";
    const { client } = await start(world);
    const health = async (n: number) =>
      (
        await client.query<{ project: { health: string } }>(
          `query H { project(id: "${uid(6, n)}") { health } }`,
        )
      ).project.health;
    expect([await health(1), await health(2)]).toEqual(["onTrack", "offTrack"]);
  });

  it("shows the blocker as issue and the blocked one as relatedIssue", async () => {
    const { client } = await start();
    const answer = await client.query<{ issue: { inverseRelations: { nodes: object[] } } }>(
      'query R { issue(id: "ACME-10") { inverseRelations { nodes { type issue { identifier } relatedIssue { identifier } } } } }',
    );
    expect(answer.issue.inverseRelations.nodes).toEqual([
      { type: "blocks", issue: { identifier: "ACME-3" }, relatedIssue: { identifier: "ACME-10" } },
    ]);
  });
});

describe("the filters of the other lists", () => {
  const eq = (value: string) => `{ eq: "${value}" }`;
  it.each([
    ["comments", `id: ${eq(uid(20, 2))}`, [uid(20, 2)]],
    ["comments", `issue: { id: ${eq(uid(8, 14))} }`, [uid(20, 1)]],
    ["documents", `id: ${eq(uid(21, 2))}`, [uid(21, 2)]],
    ["documents", `title: ${eq("d1")}`, [uid(21, 1)]],
    ["documents", `project: { id: ${eq(uid(6, 2))} }`, [uid(21, 2)]],
    ["documents", `issue: { id: ${eq(uid(8, 14))} }`, [uid(21, 1)]],
    ["projects", `id: ${eq(uid(6, 2))}`, [uid(6, 2)]],
    ["projects", `name: ${eq("Harbor")}`, [uid(6, 1)]],
    ["projects", `status: { type: ${eq("planned")} }`, [uid(6, 2)]],
    ["projects", `accessibleTeams: { some: { key: ${eq("OTHER")} } }`, [uid(6, 2)]],
    ["projectMilestones", `id: ${eq(uid(7, 2))}`, [uid(7, 2)]],
    ["projectMilestones", `name: ${eq("L1")}`, [uid(7, 9)]],
    ["projectMilestones", `project: { id: ${eq(uid(6, 2))} }`, [uid(7, 9)]],
    ["projectUpdates", `id: ${eq(uid(22, 2))}`, [uid(22, 2)]],
    ["projectUpdates", `project: { id: ${eq(uid(6, 1))} }`, [uid(22, 1)]],
    ["issueLabels", `id: ${eq(uid(4, 2))}`, [uid(4, 2)]],
    ["issueLabels", `name: ${eq("db")}`, [uid(4, 11)]],
    ["issueLabels", "team: { null: true }", [uid(4, 90)]],
    ["workflowStates", `id: ${eq(uid(3, 2))}`, [uid(3, 2)]],
    ["workflowStates", `name: ${eq("Done")}`, [uid(3, 5)]],
    ["workflowStates", `type: ${eq("triage")}`, [uid(3, 90)]],
    ["workflowStates", `team: { key: ${eq("OTHER")} }`, [uid(3, 90)]],
    ["teams", `id: ${eq(uid(1, 2))}`, [uid(1, 2)]],
    ["teams", `key: ${eq("ACME")}`, [uid(1, 1)]],
    ["teams", `name: ${eq("Other")}`, [uid(1, 2)]],
    ["users", `id: ${eq(uid(2, 3))}`, [uid(2, 3)]],
    ["users", `name: ${eq("grace")}`, [uid(2, 3)]],
    ["users", `displayName: ${eq("ada")}`, [uid(2, 1)]],
  ])("%s by %s", async (list, filter, ids) => {
    const { client } = await start(pairs());
    expect(await idsIn(client, `${list}(filter: { ${filter} }) { nodes { id } }`, list)).toEqual(
      ids,
    );
  });
});

describe("the fake's writes", () => {
  it("number a new issue after the highest and place it first in its status", async () => {
    const { client, world } = await start();
    const made = (
      await client.mutate<Created>(CREATE, input({ stateId: uid(3, 2), sortOrder: 9999 }))
    ).issueCreate.issue;
    expect(made.identifier).toBe("ACME-21");
    const todo = world.issues.filter((i) => i.stateId === uid(3, 2));
    expect(made.sortOrder).toBe(Math.min(...todo.map((i) => i.sortOrder)));
    expect(todo.filter((i) => i.sortOrder === made.sortOrder)).toHaveLength(1);
  });

  it("keep the order sent with preserveSortOrderOnCreate, and default to the backlog", async () => {
    const { client } = await start();
    const change = { sortOrder: 9999, preserveSortOrderOnCreate: true };
    const made = (await client.mutate<Created>(CREATE, input(change))).issueCreate.issue;
    expect(made).toMatchObject({ sortOrder: 9999, state: { name: "Backlog" } });
  });

  it("use an id the client made, once", async () => {
    const { client, world } = await start();
    const id = uid(77, 1);
    expect((await client.mutate<Created>(CREATE, input({ id }))).issueCreate.issue.id).toBe(id);
    await expect(client.mutate(CREATE, input({ id }))).rejects.toThrow("already exists");
    await expect(client.mutate(CREATE, input({ id: "abc" }))).rejects.toThrow("UUID v4");
    expect(world.issues.filter((i) => i.id === id)).toHaveLength(1);
  });

  it("add and remove labels together, but not with labelIds", async () => {
    const { client } = await start();
    const change = { addedLabelIds: [uid(4, 10)], removedLabelIds: [uid(4, 2)] };
    const answer = await client.mutate<{ issueUpdate: { issue: { labelIds: string[] } } }>(UPDATE, {
      id: "ACME-14",
      input: change,
    });
    expect(answer.issueUpdate.issue.labelIds).toEqual([uid(4, 10)]);
    await expect(
      client.mutate(UPDATE, {
        id: "ACME-14",
        input: { labelIds: [], addedLabelIds: [uid(4, 11)] },
      }),
    ).rejects.toThrow("labelIds cannot be used with");
  });

  it("refuse a group, a retired label and a second label of one group", async () => {
    const world = acmeWorld();
    const like = world.labels[0] as World["labels"][number];
    world.labels.push({ ...like, id: uid(4, 50), name: "G", isGroup: true });
    world.labels.push({ ...like, id: uid(4, 51), name: "a", parentId: uid(4, 50) });
    world.labels.push({ ...like, id: uid(4, 52), name: "b", parentId: uid(4, 50) });
    world.labels.push({ ...like, id: uid(4, 53), name: "old", retired: true });
    const { client } = await start(world);
    const add = (...ids: string[]) =>
      client.mutate(UPDATE, { id: "ACME-14", input: { addedLabelIds: ids } });
    await expect(add(uid(4, 50))).rejects.toThrow("group cannot be applied");
    await expect(add(uid(4, 53))).rejects.toThrow("retired");
    await expect(add(uid(4, 51), uid(4, 52))).rejects.toThrow("one label per group");
  });

  it("leave a document's text unchanged for an empty text", async () => {
    const { client, world } = await start();
    await client.mutate(
      "mutation D($input: DocumentCreateInput!) { documentCreate(input: $input) { success } }",
      { input: { title: "Spec", content: "words", projectId: uid(6, 1) } },
    );
    const id = world.documents[0]?.id;
    const update = (change: object) =>
      client.mutate(
        "mutation U($id: String!, $input: DocumentUpdateInput!) { documentUpdate(id: $id, input: $input) { success } }",
        { id, input: change },
      );
    await update({ content: "", title: "Spec 2" });
    expect(world.documents[0]).toMatchObject({ title: "Spec 2", content: "words" });
    await update({ content: "new words" });
    expect(world.documents[0]?.content).toBe("new words");
  });

  const comment = (client: Client) =>
    client.mutate(
      "mutation C($input: CommentCreateInput!) { commentCreate(input: $input) { success } }",
      { input: { issueId: "ACME-14", body: "Note" } },
    );
  const relate = (client: Client) =>
    client.mutate(
      "mutation R($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }",
      { input: { issueId: "ACME-14", relatedIssueId: "ACME-15", type: "blocks" } },
    );

  it.each([
    ["a comment", { commentBumps: true, relationBumps: false }, comment, [14]],
    ["a relation", { commentBumps: false, relationBumps: true }, relate, [14, 15]],
  ])("move updatedAt for %s only when its switch is on", async (_name, on, write, numbers) => {
    const { client, world } = await start();
    const times = () => [14, 15].map((n) => world.issues.find((i) => i.number === n)?.updatedAt);
    const before = times();
    // The other switch alone moves nothing.
    world.behaviour = { commentBumps: !on.commentBumps, relationBumps: !on.relationBumps };
    await write(client);
    expect(times()).toEqual(before);
    world.behaviour = on;
    await write(client);
    expect([14, 15].filter((_n, at) => times()[at] !== before[at])).toEqual(numbers);
  });

  it("assign, keep and unassign with assigneeId", async () => {
    const { client, world } = await start();
    const change = (value: object) => client.mutate(UPDATE, { id: "ACME-14", input: value });
    const assignee = () => world.issues.find((i) => i.number === 14)?.assigneeId;
    await change({ assigneeId: uid(2, 3) });
    expect(assignee()).toBe(uid(2, 3));
    await change({ priority: 1 });
    expect(assignee()).toBe(uid(2, 3));
    await change({ assigneeId: null });
    expect(assignee()).toBeNull();
  });

  it.each([
    ["a state of another team", { stateId: uid(3, 90) }, "state of another team"],
    ["a milestone of another project", { projectId: uid(6, 2) }, "milestone of another project"],
    ["an empty title", { title: " " }, "title must not be empty"],
    ["a priority out of range", { priority: 5 }, "priority must be between"],
    ["an unknown assignee", { assigneeId: uid(2, 99) }, "Entity not found: User"],
    ["itself as parent", { parentId: uid(8, 14) }, "its own parent"],
  ])("refuse %s and change nothing", async (_name, value, why) => {
    const world = acmeWorld();
    world.teams.push({ id: uid(1, 2), key: "OTHER", name: "Other" });
    world.states.push({
      id: uid(3, 90),
      teamId: uid(1, 2),
      name: "Todo",
      type: "unstarted",
      position: 0,
    });
    const { client } = await start(world);
    const before = JSON.stringify(world.issues);
    await expect(client.mutate(UPDATE, { id: "ACME-14", input: value })).rejects.toThrow(why);
    expect(JSON.stringify(world.issues)).toBe(before);
  });

  it("check the issue of a changed document and store its UUID", async () => {
    const { client, world } = await start();
    await client.mutate(
      "mutation D($input: DocumentCreateInput!) { documentCreate(input: $input) { success } }",
      { input: { title: "Spec", projectId: uid(6, 1) } },
    );
    const update = (value: object) =>
      client.mutate(
        "mutation U($id: String!, $input: DocumentUpdateInput!) { documentUpdate(id: $id, input: $input) { success } }",
        { id: world.documents[0]?.id, input: value },
      );
    await expect(update({ issueId: "nope" })).rejects.toThrow("Entity not found: Issue");
    expect(world.documents[0]?.issueId).toBeNull();
    await update({ issueId: "ACME-14" });
    expect(world.documents[0]?.issueId).toBe(uid(8, 14));
  });

  it("refuse a project priority, which the fake does not hold", async () => {
    const { client, world } = await start();
    await expect(
      client.mutate(
        "mutation P($input: ProjectCreateInput!) { projectCreate(input: $input) { success } }",
        { input: { name: "Reef", teamIds: [uid(1, 1)], priority: 1 } },
      ),
    ).rejects.toThrow('Field "priority" is not defined');
    expect(world.projects).toHaveLength(2);
  });

  it("make labels, projects, milestones and project updates", async () => {
    const { client, world } = await start();
    const make = (name: string, type: string, value: object) =>
      client.mutate(`mutation M($input: ${type}!) { ${name}(input: $input) { success } }`, {
        input: value,
      });
    await make("issueLabelCreate", "IssueLabelCreateInput", { name: "new", teamId: uid(1, 1) });
    await expect(
      make("issueLabelCreate", "IssueLabelCreateInput", { name: "NEW", teamId: uid(1, 1) }),
    ).rejects.toThrow("already exists");
    await make("projectCreate", "ProjectCreateInput", { name: "Reef", teamIds: [uid(1, 1)] });
    await make("projectMilestoneCreate", "ProjectMilestoneCreateInput", {
      name: "M3",
      projectId: uid(6, 1),
    });
    await make("projectUpdateCreate", "ProjectUpdateCreateInput", {
      projectId: uid(6, 1),
      body: "Going well",
    });
    await client.mutate(
      "mutation P($id: String!, $input: ProjectUpdateInput!) { projectUpdate(id: $id, input: $input) { success } }",
      { id: uid(6, 1), input: { statusId: uid(5, 4) } },
    );
    expect(world.labels.at(-1)?.name).toBe("new");
    expect(world.projects.at(-1)).toMatchObject({ name: "Reef", statusId: uid(5, 1) });
    expect(world.milestones.at(-1)).toMatchObject({ name: "M3", sortOrder: 31 });
    expect(world.projectUpdates).toMatchObject([{ body: "Going well", health: "onTrack" }]);
    expect(world.projects[0]?.completedAt).not.toBeNull();
  });

  it("record every request with its operation, variables and key header", async () => {
    const { client, fake } = await start();
    await client.mutate(CREATE, input());
    expect(fake.requests).toEqual([{ operation: "New", variables: input(), authorization: KEY }]);
  });

  it("refuse a key sent as a bearer token", async () => {
    const { fake } = await start();
    const bearer = createClient({ key: "Bearer", url: fake.url, timeoutMs: 5000, maxWaitSec: 0 });
    await expect(bearer.query("query A { viewer { id } }")).resolves.toBeDefined();
    const answer = await fetch(fake.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ query: "query A { viewer { id } }", operationName: "A" }),
    });
    expect(answer.status).toBe(401);
  });
});

describe("the fake's faults", () => {
  const written = (w: World) => w.issues.filter((i) => i.title === "New").length;

  it.each([
    ["timeout_before", "uncertain", 0],
    ["timeout_after", "uncertain", 1],
    ["drop_after", "uncertain", 1],
    ["partial", "rejected", 1],
    ["http_500", "uncertain", 0],
    ["rate_limit", "rate_limited", 0],
    ["graphql_error", "rejected", 0],
    ["forbidden", "forbidden", 0],
    ["redirect", "uncertain", 0],
  ] as const)("%s ends as %s with %i issue written", async (kind, error, count) => {
    // Long enough for the fake to have written before the client gives up.
    const limit = kind.startsWith("timeout") ? 1000 : undefined;
    const { client, fake, world } = await start(undefined, limit);
    fake.fail({ kind });
    const failed = await client.mutate(CREATE, input()).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(LinearError);
    expect((failed as LinearError).kind).toBe(error);
    expect(written(world)).toBe(count);
  });

  it("strike only the named operation, as often as told", async () => {
    const { client, fake } = await start();
    fake.fail({ kind: "http_500", operation: "New", times: 2 });
    await expect(client.query("query A { viewer { id } }")).resolves.toBeDefined();
    await expect(client.mutate(CREATE, input())).rejects.toMatchObject({ kind: "uncertain" });
    await expect(client.mutate(CREATE, input())).rejects.toMatchObject({ kind: "uncertain" });
    await expect(client.mutate(CREATE, input())).resolves.toBeDefined();
  });

  it("pass on the seconds of a rate limit", async () => {
    const { client, fake } = await start();
    fake.fail({ kind: "rate_limit", retryAfterSec: 30 });
    await expect(client.query("query A { viewer { id } }")).rejects.toMatchObject({
      retryAfterSec: 30,
    });
  });

  it("before() changes the world once, just before that operation runs", async () => {
    const { client, fake } = await start();
    let times = 0;
    fake.before("A", (w) => {
      times += 1;
      (w.users[0] as World["users"][number]).displayName = "changed";
    });
    const ask = (name: string) =>
      client.query<{ viewer: { displayName: string } }>(`query ${name} { viewer { displayName } }`);
    expect((await ask("B")).viewer.displayName).toBe("ada");
    expect((await ask("A")).viewer.displayName).toBe("changed");
    await ask("A");
    expect(times).toBe(1);
  });
});
