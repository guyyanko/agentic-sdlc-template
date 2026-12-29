import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACME_CONFIG,
  add,
  alter,
  block,
  issue,
  KEY,
  label,
  otherTeam,
  type Setup,
  setup,
  state,
  uid,
} from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const next = async (s: Setup) => {
  const r = await s.run("linear next");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r.lines;
};
const done = (s: Setup, ...numbers: number[]) => {
  for (const n of numbers) issue(s.world, n).stateId = state(s.world, "Done");
};

const NOT_STARTED =
  'NONE no started project has unfinished issues; one that is not started is left out until "linear project start"';

describe("linear next", () => {
  it("follows the manual order inside a milestone, not the numbers", async () => {
    const s = await setup();
    issue(s.world, 14).sortOrder = 200;
    issue(s.world, 15).sortOrder = 135;
    expect((await next(s)).slice(0, 2)).toEqual([
      "NEXT ACME-15 Made-up work 15",
      "why: project Harbor, milestone M1 (2 of 3), 5 of 6 there in manual order",
    ]);
  });

  it("is not held up by an archived question", async () => {
    const s = await setup();
    issue(s.world, 20).archivedAt = "2026-01-06T09:00:00.000Z";
    expect((await next(s))[0]).toBe("NEXT ACME-11 Made-up work 11");
  });

  it("is held up by a live question below an archived parent", async () => {
    const s = await setup();
    const middle = add(s.world, 30, {
      parentId: issue(s.world, 14).id,
      projectId: null,
      projectMilestoneId: null,
      archivedAt: "2026-01-06T09:00:00.000Z",
    });
    issue(s.world, 20).parentId = middle.id;
    for (const n of [11, 12]) issue(s.world, n).stateId = state(s.world, "Done");
    expect(await next(s)).toContain("skipped ACME-14: waits on ACME-20 (needs-you)");
  });

  it("looks at no project of another team", async () => {
    const s = await setup();
    otherTeam(s.world);
    const [first] = s.world.issues.filter((i) => i.number === 14);
    add(s.world, 60, {
      projectId: uid(6, 50),
      projectMilestoneId: first?.projectMilestoneId ?? null,
    });
    expect((await next(s))[1]).toContain("project Harbor");
  });

  it("counts a label from the second page of an issue's labels", async () => {
    const s = await setup();
    const [first] = s.world.labels;
    const extra = Array.from({ length: 20 }, (_, n) => uid(4, 100 + n));
    for (const [n, id] of extra.entries()) {
      s.world.labels.push({
        ...(first as (typeof s.world.labels)[number]),
        id,
        name: `extra-${n}`,
        createdAt: "2026-02-01T09:00:00.000Z",
      });
    }
    issue(s.world, 14).labelIds.push(...extra);
    expect((await next(s))[0]).toBe("NEXT ACME-14 Made-up work 14");
  });

  it("fails when Linear leaves out the blockers of an issue", async () => {
    const s = await setup();
    alter("ReadBlockers", (data: { issues: { nodes: unknown[] } }) => data.issues.nodes.pop());
    const r = await s.run("linear next");
    expect(r.out).toBe("FAILED Linear did not return the blockers of every issue; try again\n");
  });

  it("fails for a team that is not there, instead of saying NONE", async () => {
    const s = await setup({
      config: { ...ACME_CONFIG, linear: { ...ACME_CONFIG.linear, team: "NOPE" } },
    });
    const r = await s.run("linear next");
    expect(r).toMatchObject({ code: 1, out: 'FAILED no team with the key "NOPE" in Linear\n' });
  });

  it("picks ACME-14 with why, and one line for each issue skipped before it", async () => {
    expect(await next(await setup())).toEqual([
      "NEXT ACME-14 Made-up work 14",
      "why: project Harbor, milestone M1 (2 of 3), 5 of 6 there in manual order",
      "skipped ACME-10: blocked by ACME-3 (In Progress)",
      "skipped ACME-11: waits on ACME-20 (needs-you)",
      "skipped ACME-12: assigned to grace",
      "skipped ACME-13: state is In Progress",
    ]);
  });

  it("keeps an issue assigned to a second account of mine", async () => {
    const s = await setup();
    done(s, 14);
    expect((await next(s))[0]).toBe("NEXT ACME-15 Made-up work 15");
    const only = await s.run("linear next", { DEVFLOW_ME: s.world.viewerId });
    expect(only.out).toContain("skipped ACME-15: assigned to ada-second");
  });

  it("still blocks on a canceled blocker, and not on a done one", async () => {
    const s = await setup();
    issue(s.world, 3).stateId = state(s.world, "Canceled");
    expect(await next(s)).toContain("skipped ACME-10: blocked by ACME-3 (Canceled)");
    done(s, 3);
    expect((await next(s))[0]).toBe("NEXT ACME-10 Made-up work 10");
  });

  it("is not blocked by a relation of another type", async () => {
    const s = await setup();
    block(s.world, 3, 14);
    const relation = s.world.relations.at(-1) as (typeof s.world.relations)[number];
    relation.type = "related";
    expect((await next(s))[0]).toBe("NEXT ACME-14 Made-up work 14");
  });

  it("finds a blocker on the second page of relations", async () => {
    const s = await setup();
    s.world.relations = [];
    block(s.world, 3, 10, "2026-01-01T09:00:00.000Z");
    for (let n = 100; n < 125; n++) {
      add(s.world, n, { stateId: state(s.world, "Done"), projectMilestoneId: null });
      block(s.world, n, 10);
    }
    expect(await next(s)).toContain("skipped ACME-10: blocked by ACME-3 (In Progress)");
    expect(s.fake.requests.map((q) => q.operation)).toContain("ReadBlockersPage");
  });

  it("waits on a needs-you three levels down, through a finished issue, and not on a done one", async () => {
    const s = await setup();
    const child = add(s.world, 30, {
      parentId: issue(s.world, 14).id,
      projectId: null,
      projectMilestoneId: null,
      stateId: state(s.world, "Done"),
    });
    const grandchild = add(s.world, 31, {
      parentId: child.id,
      projectId: null,
      projectMilestoneId: null,
    });
    const question = add(s.world, 32, {
      parentId: grandchild.id,
      projectId: null,
      projectMilestoneId: null,
      labelIds: [label(s.world, "needs-you")],
    });
    expect(await next(s)).toContain("skipped ACME-14: waits on ACME-32 (needs-you)");
    question.stateId = state(s.world, "Done");
    expect((await next(s))[0]).toBe("NEXT ACME-14 Made-up work 14");
  });

  it("goes to the next milestone when all of one are skipped", async () => {
    const s = await setup();
    done(s, 14, 15);
    const lines = await next(s);
    expect(lines.slice(0, 2)).toEqual([
      "NEXT ACME-16 Made-up work 16",
      "why: project Harbor, milestone M2 (3 of 3), 1 of 1 there in manual order",
    ]);
    expect(lines).toHaveLength(6);
  });

  it("goes past a finished milestone and one with nothing to pick to a full one", async () => {
    const s = await setup();
    done(s, 10, 11, 12, 13, 14, 15, 20);
    add(s.world, 40, { labelIds: [label(s.world, "task")] });
    expect(await next(s)).toEqual([
      "NEXT ACME-16 Made-up work 16",
      "why: project Harbor, milestone M2 (3 of 3), 1 of 1 there in manual order",
    ]);
  });

  it("picks an issue labelled request, and no task", async () => {
    const s = await setup();
    issue(s.world, 10).labelIds = [label(s.world, "task")];
    s.world.relations = [];
    issue(s.world, 11).labelIds = [label(s.world, "request")];
    s.world.issues = s.world.issues.filter((i) => i.number !== 20);
    expect((await next(s))[0]).toBe("NEXT ACME-11 Made-up work 11");
  });

  it("says NONE when every milestone has nothing left", async () => {
    const s = await setup();
    done(s, 10, 11, 12, 13, 14, 15, 16, 20);
    add(s.world, 40, { labelIds: [label(s.world, "task")] });
    expect(await next(s)).toEqual(["NONE nothing in project Harbor can be picked up"]);
  });

  it("names the way from project create to an offered issue: project start", async () => {
    const s = await setup();
    for (const p of s.world.projects) p.statusId = uid(5, 2);
    expect((await s.run("linear project create Reef")).code).toBe(0);
    expect((await s.run("linear project milestone Reef M1")).code).toBe(0);
    const reef = s.world.projects.find((p) => p.name === "Reef");
    const first = s.world.milestones.find((m) => m.projectId === reef?.id);
    add(s.world, 70, { projectId: reef?.id as string, projectMilestoneId: first?.id as string });
    expect(await next(s)).toEqual([NOT_STARTED]);
    expect((await s.run("linear project start Reef")).out).toBe('OK "Reef" started\n');
    expect((await next(s))[0]).toBe("NEXT ACME-70 Made-up work 70");
  });

  it("says NONE without a started project, and for an ignored one", async () => {
    const s = await setup();
    for (const p of s.world.projects) p.statusId = uid(5, 2);
    expect(await next(s)).toEqual([NOT_STARTED]);
    const ignored = await setup({
      config: {
        ...ACME_CONFIG,
        linear: { ...ACME_CONFIG.linear, projects: { ignore: ["Harbor"] } },
      },
    });
    expect(await next(ignored)).toEqual([NOT_STARTED]);
  });

  it("caps the skipped lines", async () => {
    const s = await setup({ config: { ...ACME_CONFIG, limits: { listItems: 2 } } });
    const lines = await next(s);
    expect(lines.slice(-3)).toEqual([
      "skipped ACME-10: blocked by ACME-3 (In Progress)",
      "skipped ACME-11: waits on ACME-20 (needs-you)",
      "… and 2 more",
    ]);
  });

  it("refuses with an empty me", async () => {
    const s = await setup();
    const r = await s.run("linear next", { DEVFLOW_ME: "" });
    expect(r).toMatchObject({ code: 1, out: expect.stringMatching(/^REFUSED "me" is empty/) });
  });

  it.each([
    "ReadStartedProjects",
    "ReadIssues",
    "ReadProjectMilestones",
    "ReadBlockers",
    "ReadLabels",
    "ReadParents",
  ])("fails, and picks nothing, on a partial answer to %s", async (operation) => {
    const s = await setup();
    s.fake.fail({ operation, kind: "partial" });
    const r = await s.run("linear next");
    expect(r.code).toBe(1);
    expect(r.lines).toHaveLength(1);
    expect(r.out).toMatch(/^FAILED Linear refused: Part of the answer is missing/);
  });

  it("fails when an issue above a question is not returned", async () => {
    const s = await setup();
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
      const sent = JSON.parse(String(init?.body));
      if (sent.operationName !== "ReadParents" || !sent.variables.filter.id) return real(url, init);
      const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
      return Promise.resolve(Response.json({ data: { issues: none } }));
    });
    const r = await s.run("linear next");
    expect(r.out).toBe("FAILED Linear did not return every issue above a needs-you issue\n");
  });

  it("fails without a needs-you label, instead of picking past the questions", async () => {
    const s = await setup();
    s.world.labels = s.world.labels.filter((l) => l.name !== "needs-you");
    for (const i of s.world.issues) i.labelIds = i.labelIds.filter((id) => id !== uid(4, 3));
    const r = await s.run("linear next");
    expect(r.out).toBe('FAILED no label "needs-you" in Linear; run devflow linear setup\n');
  });
});

describe("linear next with the known key in a title", () => {
  it("prints no piece of it, also with an escape byte right before it", async () => {
    const s = await setup();
    for (const one of s.world.issues) one.title = `${one.title} \x1b${KEY}`;
    const r = await s.run("linear next");
    expect(r.out).toMatch(/^NEXT ACME-[0-9]+ .* {2}ey\]$/m);
    expect(r.out).not.toContain(KEY.slice(1));
  });
});

// Every name of Linear that next prints, each with an escape byte before the known key: only
// knowing the key hides it then.
describe("linear next with the known key in a name", () => {
  const named = `made-up \x1b${KEY}`;
  /** The escape byte takes the "[k" of the mark with it when the line is cleaned. */
  const shown = "made-up  ey]";
  const harbor = (s: Setup) => {
    const found = s.world.projects.find((p) => p.name === "Harbor");
    Object.assign(found ?? {}, { name: named });
    return found;
  };
  const assignAll = (s: Setup) => {
    for (const one of s.world.issues) one.assigneeId = uid(2, 3);
  };

  it("hides it in the names of the project and the milestone of the why line", async () => {
    const s = await setup();
    harbor(s);
    for (const milestone of s.world.milestones) milestone.name = named;
    const out = await next(s);
    expect(out[1]).toContain(`why: project ${shown}, milestone ${shown} (`);
    expect(out.join("\n")).not.toContain(KEY.slice(1));
  });

  it("hides it in the name of the project when nothing can be picked up", async () => {
    const s = await setup();
    harbor(s);
    assignAll(s);
    const out = await next(s);
    expect(out[0]).toBe(`NONE nothing in project ${shown} can be picked up`);
    expect(out.join("\n")).not.toContain(KEY.slice(1));
  });

  it("hides it in the name of the assignee of a skipped line", async () => {
    const s = await setup();
    assignAll(s);
    const grace = s.world.users.find((u) => u.id === uid(2, 3));
    Object.assign(grace ?? {}, { displayName: named });
    const out = await next(s);
    expect(out).toContain(`skipped ACME-14: assigned to ${shown}`);
    expect(out.join("\n")).not.toContain(KEY.slice(1));
  });

  it("hides it in the name of the state of a skipped line", async () => {
    const s = await setup();
    const teamId = uid(1, 1);
    s.world.states.push({ id: uid(3, 80), teamId, name: named, type: "unstarted", position: 9 });
    issue(s.world, 14).stateId = uid(3, 80);
    issue(s.world, 14).sortOrder = 1;
    const out = await next(s);
    expect(out).toContain(`skipped ACME-14: state is ${shown}`);
    expect(out.join("\n")).not.toContain(KEY.slice(1));
  });
});
