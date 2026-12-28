import { describe, expect, it } from "vitest";
import { ACME_CONFIG, add, issue, KEY, label, otherTeam, setup, state, uid } from "./helpers.ts";

const ids = (lines: string[]) => lines.map((l) => l.split(" ")[0]);

/** No four letters of the key, and no start of it left before the cut mark. */
const expectNoPiece = (out: string, where: string) => {
  for (let i = 0; i + 4 <= KEY.length; i++) {
    expect(out, where).not.toContain(KEY.slice(i, i + 4));
  }
  expect(out, where).not.toMatch(/ te?s?…/);
};

describe("linear board", () => {
  it("lists active work first, then by manual order, one line each", async () => {
    const s = await setup();
    const r = await s.run("linear board");
    expect(r.code).toBe(0);
    // The started states before Todo; inside a state by sortOrder, not by number.
    expect(ids(r.lines)).toEqual([13, 3, 20, 16, 10, 11, 12, 14, 15].map((n) => `ACME-${n}`));
    expect(r.lines).toContain("ACME-12 [Todo] grace work-package · Made-up work 12");
    expect(r.lines).toContain("ACME-14 [Todo] - work-package · Made-up work 14");
  });

  it("orders started, unstarted, triage, then backlog", async () => {
    const s = await setup();
    s.world.issues = s.world.issues.filter((i) => i.number === 14);
    const teamId = uid(1, 1);
    s.world.states.push({ id: uid(3, 70), teamId, name: "Triage", type: "triage", position: 0 });
    add(s.world, 21, { stateId: state(s.world, "Backlog"), sortOrder: 1 });
    add(s.world, 22, { stateId: uid(3, 70), sortOrder: 2 });
    add(s.world, 23, { stateId: state(s.world, "In Progress"), sortOrder: 3000 });
    const r = await s.run("linear board");
    expect(ids(r.lines)).toEqual([23, 14, 22, 21].map((n) => `ACME-${n}`));
  });

  it("shows three issues in progress among 40 in the backlog", async () => {
    const s = await setup();
    const [template] = s.world.issues.filter((i) => i.number === 14);
    s.world.issues = [template as (typeof s.world.issues)[number]];
    Object.assign(s.world.issues[0] ?? {}, { stateId: state(s.world, "Backlog") });
    for (let n = 101; n < 140; n++) add(s.world, n, { stateId: state(s.world, "Backlog") });
    for (const n of [201, 202, 203]) add(s.world, n, { stateId: state(s.world, "In Progress") });
    const r = await s.run("linear board");
    expect(r.lines).toHaveLength(31);
    expect(ids(r.lines.slice(0, 3))).toEqual(["ACME-201", "ACME-202", "ACME-203"]);
    expect(r.lines[30]).toBe("… and 13 more");
  });

  it("leaves out the issues of another team", async () => {
    const s = await setup();
    otherTeam(s.world);
    const r = await s.run("linear board");
    expect(r.lines).toHaveLength(9);
    expect(r.out).not.toContain("OTHER-");
  });

  it("orders states of one type by their position, not their name", async () => {
    const s = await setup();
    const stateId = uid(3, 60);
    const teamId = uid(1, 1);
    s.world.states.push({ id: stateId, teamId, name: "Blocked", type: "started", position: 9 });
    Object.assign(issue(s.world, 14), { stateId, sortOrder: 1 });
    expect(ids((await s.run("linear board inflight")).lines)).toEqual([
      "ACME-13",
      "ACME-3",
      "ACME-14",
    ]);
  });

  it("mine lists what any of my accounts has", async () => {
    const s = await setup();
    expect(ids((await s.run("linear board mine")).lines)).toEqual(["ACME-13", "ACME-15"]);
  });

  it("inflight lists the started ones", async () => {
    const s = await setup();
    expect(ids((await s.run("linear board inflight")).lines)).toEqual(["ACME-13", "ACME-3"]);
  });

  it("needs lists the unfinished issues labelled needs-you", async () => {
    const s = await setup();
    add(s.world, 30, { labelIds: [label(s.world, "needs-you")], stateId: state(s.world, "Done") });
    expect(ids((await s.run("linear board needs")).lines)).toEqual(["ACME-20"]);
  });

  it("says so when there is nothing", async () => {
    const s = await setup();
    s.world.issues = [];
    expect((await s.run("linear board")).out).toBe("no unfinished issues\n");
    expect((await s.run("linear board mine")).out).toBe(
      "no unfinished issues are assigned to you\n",
    );
    expect((await s.run("linear board inflight")).out).toBe("no issues are in progress\n");
    expect((await s.run("linear board needs")).out).toBe("no issues need you\n");
  });

  it("keeps no part of a key that lies across the cut of a name, state, labels or title", async () => {
    const s = await setup();
    // Joined here so that no scanner takes it for a real key.
    const key = ["lin", "api", "Q".repeat(40)].join("_");
    const across = (before: number) => `${"n".repeat(before)} ${key}`;
    const one = issue(s.world, 14);
    const teamId = uid(1, 1);
    const stateId = uid(3, 61);
    s.world.states.push({ id: stateId, teamId, name: across(5), type: "unstarted", position: 9 });
    const labelId = uid(4, 61);
    const [template] = s.world.labels;
    s.world.labels.push({
      ...(template as (typeof s.world.labels)[number]),
      id: labelId,
      name: across(25),
    });
    const grace = s.world.users.find((u) => u.id === uid(2, 3));
    Object.assign(grace ?? {}, { displayName: across(5) });
    Object.assign(one, { assigneeId: uid(2, 3), stateId, labelIds: [labelId] });
    // The title starts some 60 characters in, so these lengths put the cut inside the key.
    for (let n = 60; n < 140; n += 3) add(s.world, 100 + n, { title: across(n) });
    one.title = "Made-up work";
    const r = await s.run("linear board");
    expect(r.code).toBe(0);
    expect(r.out).toContain("nnnnn ");
    expect(r.out).not.toContain("lin_api_");
    expect(r.out).not.toContain("QQ");
  });

  it("keeps no part of a key with a hidden character in it that lies across the cut", async () => {
    const s = await setup();
    // Joined here so that no scanner takes it for a real key.
    const key = ["lin", "api", "Q".repeat(40)].join("_");
    const split = `${key.slice(0, 12)}\u200b${key.slice(12)}`;
    for (let n = 60; n < 140; n += 3) add(s.world, 100 + n, { title: `${"n".repeat(n)} ${split}` });
    const r = await s.run("linear board");
    expect(r.out).toContain("nnnnn ");
    expect(r.out).not.toContain("lin_api_");
    expect(r.out).not.toContain("QQ");
  });

  it("stops at limits.listItems and counts the rest", async () => {
    const s = await setup({ config: { ...ACME_CONFIG, limits: { listItems: 3 } } });
    const r = await s.run("linear board");
    expect(r.lines).toHaveLength(4);
    expect(r.lines[3]).toBe("… and 6 more");
  });

  it("reads every page", async () => {
    const s = await setup({ config: { ...ACME_CONFIG, limits: { listItems: 500 } } });
    for (let n = 100; n < 250; n++) add(s.world, n);
    expect((await s.run("linear board")).lines).toHaveLength(159);
    expect(s.fake.requests.filter((q) => q.operation === "ReadIssues")).toHaveLength(2);
  });

  it("reads every page of an issue's labels", async () => {
    const s = await setup();
    const [first] = s.world.labels;
    for (let n = 0; n < 25; n++) {
      s.world.labels.push({
        ...(first as (typeof s.world.labels)[number]),
        id: uid(4, 100 + n),
        name: `extra-${n}`,
        createdAt: "2026-02-01T09:00:00.000Z",
      });
      issue(s.world, 14).labelIds.push(uid(4, 100 + n));
    }
    await s.run("linear board");
    expect(s.fake.requests.map((q) => q.operation)).toContain("ReadIssueLabels");
  });

  it("keeps a title with a line break, escapes and direction marks on one cut line", async () => {
    const s = await setup();
    issue(s.world, 14).title = `a\nOK ACME-1 claimed \u001b[31mred \u202Eback ${"x".repeat(300)}`;
    const r = await s.run("linear board");
    const line = r.lines.find((l) => l.startsWith("ACME-14")) as string;
    expect(line).toContain("a OK ACME-1 claimed  red back xxx");
    expect(Array.from(line)).toHaveLength(140);
    expect(line.endsWith("…")).toBe(true);
    expect(r.lines).toHaveLength(9);
  });

  it("refuses mine with an empty me, and works without me otherwise", async () => {
    const s = await setup();
    const env = { DEVFLOW_ME: "" };
    const mine = await s.run("linear board mine", env);
    expect(mine).toMatchObject({ code: 1, out: expect.stringMatching(/^REFUSED "me" is empty/) });
    expect((await s.run("linear board", env)).code).toBe(0);
  });

  it("fails when the team is not there rather than showing an empty board", async () => {
    const s = await setup({
      config: { ...ACME_CONFIG, linear: { ...ACME_CONFIG.linear, team: "NOPE" } },
    });
    const r = await s.run("linear board");
    expect(r).toMatchObject({ code: 1, out: 'FAILED no team with the key "NOPE" in Linear\n' });
  });

  it.each(["linear board everything", "linear board mine needs"])("%s exits 2", async (args) => {
    expect((await (await setup()).run(args)).code).toBe(2);
  });
});

// The key of these tests has no shape of a Linear key: only knowing it hides it.
describe("linear board with the known key in a title", () => {
  /** The title of ACME-14, the only issue, and the line that board prints for it. */
  async function lines(titles: string[]): Promise<string[]> {
    const s = await setup();
    s.world.issues = s.world.issues.filter((i) => i.number === 14);
    const out: string[] = [];
    for (const title of titles) {
      issue(s.world, 14).title = title;
      const r = await s.run("linear board");
      expect(r.code, r.out + r.err).toBe(0);
      out.push(r.out);
    }
    return out;
  }

  it("prints no piece of it at any place across the cut", async () => {
    const titles = Array.from({ length: 30 }, (_, i) => `${"n".repeat(84 + i)} ${KEY}`);
    const out = await lines(titles);
    for (const [i, one] of out.entries()) expectNoPiece(one, `${i}`);
    // The key really was in reach of the cut, and the line was cut.
    expect(out.some((one) => one.includes("…"))).toBe(true);
    expect(out.some((one) => one.includes("[key]"))).toBe(true);
  });

  it("prints no piece of it with an escape byte right before it", async () => {
    const [out = ""] = await lines([`x \x1b${KEY} y`]);
    expectNoPiece(out, "escape");
    expect(out).toContain("x  ey] y");
  });

  it("hides it in the name of the assignee before that name is cut", async () => {
    const s = await setup();
    const grace = s.world.users.find((u) => u.id === uid(2, 3));
    Object.assign(grace ?? {}, { displayName: `graceful hop ${KEY}` });
    const r = await s.run("linear board");
    expect(r.out).toContain("ACME-12 [Todo] graceful hop [key] ");
    expectNoPiece(r.out, "assignee");
  });
});
