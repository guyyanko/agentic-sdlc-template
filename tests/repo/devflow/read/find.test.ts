import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Copy } from "../../../../scripts/devflow/linear/copy.ts";
import {
  ACME_CONFIG,
  add,
  comment,
  issue,
  KEY,
  otherTeam,
  read,
  type Setup,
  setup,
  state,
  uid,
} from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const ids = (lines: string[]) => lines.map((l) => l.split(" ")[0]);
const copy = (s: Setup) =>
  JSON.parse(read(join(s.home, ".local", "state", "devflow", "acme-app", "issues.json"))) as Copy;
const searches = (s: Setup) => s.fake.requests.filter((q) => q.operation === "ReadIssues");
type Since = { or?: [{ updatedAt: { gte: string } }, unknown] };
/** The mark each refresh asked from, or "all" for a full read. */
const filters = (s: Setup) =>
  searches(s).map((q) => (q.variables.filter as Since).or?.[0].updatedAt.gte ?? "all");
const touch = (s: Setup, number: number, at: string, title: string) =>
  Object.assign(issue(s.world, number), { updatedAt: at, title });

describe("linear find", () => {
  it("matches every word in identifier, title, description or labels, title matches first", async () => {
    const s = await setup();
    issue(s.world, 10).description = "The Harbour lamp";
    issue(s.world, 15).title = "Lamp for the harbour";
    expect(ids((await s.run("linear find LAMP harbour")).lines)).toEqual(["ACME-15", "ACME-10"]);
    expect(ids((await s.run("linear find acme-14 work-package")).lines)).toEqual(["ACME-14"]);
    expect((await s.run("linear find lamp nothing")).out).toBe("no issue matches\n");
  });

  it("lists active work first and finished issues last, title matches before the others", async () => {
    const s = await setup();
    const teamId = uid(1, 1);
    s.world.states.push(
      { id: uid(3, 70), teamId, name: "Triage", type: "triage", position: 0 },
      { id: uid(3, 71), teamId, name: "Duplicate", type: "duplicate", position: 0 },
    );
    const lamp = (n: number, stateId: string) => add(s.world, n, { title: `Lamp ${n}`, stateId });
    lamp(21, uid(3, 71));
    lamp(22, state(s.world, "Canceled"));
    lamp(23, state(s.world, "Done"));
    lamp(24, state(s.world, "Backlog"));
    lamp(25, uid(3, 70));
    lamp(26, state(s.world, "Todo"));
    lamp(27, state(s.world, "In Progress"));
    add(s.world, 28, { description: "A lamp", stateId: state(s.world, "In Progress") });
    expect(ids((await s.run("linear find lamp")).lines)).toEqual(
      [27, 26, 25, 24, 23, 22, 21, 28].map((n) => `ACME-${n}`),
    );
  });

  it("leaves archived issues out, and caps like board", async () => {
    const s = await setup({ config: { ...ACME_CONFIG, limits: { listItems: 2 } } });
    for (const i of s.world.issues) i.archivedAt = "2026-01-06T09:00:00.000Z";
    add(s.world, 50, { archivedAt: null });
    expect(ids((await s.run("linear find made")).lines)).toEqual(["ACME-50"]);
    for (const i of s.world.issues) i.archivedAt = null;
    s.clock = new Date("2026-01-12T12:00:00.000Z");
    const r = await s.run("linear find made");
    expect(r.lines).toHaveLength(3);
    expect(r.lines[2]).toBe("… and 10 more");
  });

  it("asks only for what changed since Linear's newest time, and sees the change", async () => {
    const s = await setup();
    issue(s.world, 3).updatedAt = "2026-01-06T09:00:00.000Z";
    await s.run("linear find work");
    touch(s, 14, "2026-01-07T09:00:00.000Z", "Renamed lamp");
    s.clock = new Date("2026-01-10T13:00:00.000Z");
    expect(ids((await s.run("linear find lamp")).lines)).toEqual(["ACME-14"]);
    expect(filters(s)).toEqual(["all", "2026-01-06T09:00:00.000Z"]);
    const team = { key: { eq: "ACME" } };
    const mark = { gte: "2026-01-06T09:00:00.000Z" };
    expect(searches(s).map((q) => q.variables.filter)).toEqual([
      { team },
      { or: [{ updatedAt: mark }, { archivedAt: mark }], team },
    ]);
    expect(copy(s).mark).toBe("2026-01-07T09:00:00.000Z");
  });

  it("holds the listed fields only, never comments or relations", async () => {
    const s = await setup();
    comment(s.world, 14, "secret-comment-text", "2026-01-07T09:00:00.000Z");
    await s.run("linear find work");
    const kept = copy(s).issues[issue(s.world, 14).id];
    expect(Object.keys(kept as object).sort()).toEqual(
      "archivedAt assignee description id identifier labels milestone parent project sortOrder state title trashed updatedAt".split(
        " ",
      ),
    );
    expect(JSON.stringify(copy(s))).not.toContain("secret-comment-text");
    expect(s.fake.requests.map((q) => q.operation)).toEqual(["ReadIssues"]);
  });

  it("reads everything again after fullRefreshHours, not before", async () => {
    const s = await setup();
    await s.run("linear find work");
    s.world.issues = s.world.issues.filter((i) => i.number !== 16);
    s.clock = new Date("2026-01-11T11:59:00.000Z");
    expect((await s.run("linear find 16")).out).toContain("ACME-16");
    s.clock = new Date("2026-01-11T12:00:00.000Z");
    expect((await s.run("linear find 16")).out).toBe("no issue matches\n");
    expect(filters(s).map((f) => f === "all")).toEqual([true, false, true]);
  });

  it("reads everything again when the workspace changed", async () => {
    const s = await setup();
    await s.run("linear find work");
    s.world.workspace.id = uid(0, 2);
    await s.run("linear find work");
    expect(filters(s).map((f) => f === "all")).toEqual([true, false, true]);
    expect(copy(s).workspace).toBe(uid(0, 2));
  });

  it("reads the newest first", async () => {
    const s = await setup();
    await s.run("linear find work");
    expect(s.fake.requests[0]?.variables.orderBy).toBe("updatedAt");
  });

  it("reads everything again when the clock went back", async () => {
    const s = await setup();
    await s.run("linear find work");
    s.clock = new Date("2026-01-09T12:00:00.000Z");
    await s.run("linear find work");
    expect(filters(s).map((f) => f === "all")).toEqual([true, true]);
  });

  it("starts a new copy when the team in the settings changed", async () => {
    const s = await setup();
    await s.run("linear find work");
    otherTeam(s.world);
    const config = { ...ACME_CONFIG, linear: { ...ACME_CONFIG.linear, team: "OTHER" } };
    writeFileSync(join(s.cwd, "devflow.config.json"), JSON.stringify(config));
    expect(ids((await s.run("linear find work")).lines)).toEqual(["OTHER-900"]);
    expect(filters(s)).toEqual(["all", "all"]);
    expect(Object.keys(copy(s).issues)).toHaveLength(1);
  });

  it("does not search the old copy after an error that is not Linear's", async () => {
    const s = await setup();
    await s.run("linear find work");
    for (const team of s.world.teams) team.key = "GONE";
    const r = await s.run("linear find work");
    expect(r).toMatchObject({ code: 1, out: 'FAILED no team with the key "ACME" in Linear\n' });
  });

  it("does not move the mark when page two fails, and searches the old copy", async () => {
    const s = await setup();
    await s.run("linear find work");
    const before = copy(s);
    for (let n = 100; n < 250; n++) add(s.world, n, { updatedAt: "2026-01-08T09:00:00.000Z" });
    const real = globalThis.fetch;
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((...args) => {
      if (++calls === 2) return Promise.reject(new Error("broken"));
      return real(...args);
    });
    s.clock = new Date("2026-01-10T13:00:00.000Z");
    const r = await s.run("linear find work");
    expect(calls).toBe(2);
    expect(r.lines[0]).toBe("could not refresh; copy of 2026-01-10T12:00:00.000Z");
    expect(r.code).toBe(0);
    expect(copy(s)).toEqual(before);
  });

  it("searches the copy when Linear is down or limits the rate, and fails without a copy", async () => {
    const s = await setup();
    const bare = await s.down("linear find work");
    expect(bare).toMatchObject({ code: 1, out: expect.stringMatching(/^FAILED Linear cannot/) });
    await s.run("linear find work");
    expect((await s.down("linear find work")).lines[0]).toMatch(/^could not refresh; copy of /);
    s.fake.fail({ kind: "rate_limit", retryAfterSec: 3600 });
    expect((await s.run("linear find work")).lines[0]).toMatch(/^could not refresh; copy of /);
  });

  it("drops an issue that was archived between two finds", async () => {
    const s = await setup();
    await s.run("linear find work");
    const at = "2026-01-08T09:00:00.000Z";
    Object.assign(issue(s.world, 14), { updatedAt: at, archivedAt: at });
    expect((await s.run("linear find acme-14")).out).toBe("no issue matches\n");
  });

  it.each([
    ["deleted", { trashed: true }],
    ["archived", {}],
  ])("drops an issue %s between two finds, whose updated time did not move", async (_n, more) => {
    const s = await setup();
    // Another issue is newer, so only its archived time can bring ACME-14 back.
    const newest = "2026-01-06T09:00:00.000Z";
    issue(s.world, 3).updatedAt = newest;
    expect((await s.run("linear find acme-14")).out).toContain("ACME-14");
    const { mark } = copy(s);
    expect(mark).toBe(newest);
    expect(Date.parse(issue(s.world, 14).updatedAt)).toBeLessThan(Date.parse(newest));
    const at = "2026-02-01T09:00:00.000Z";
    Object.assign(issue(s.world, 14), { ...more, archivedAt: at });
    expect((await s.run("linear find acme-14")).out).toBe("no issue matches\n");
    expect(searches(s)).toHaveLength(2);
    expect(copy(s).mark).toBe(mark);
  });

  it("leaves out an issue in the trash that has no archived time", async () => {
    const s = await setup();
    issue(s.world, 14).trashed = true;
    expect((await s.run("linear find acme-14")).out).toBe("no issue matches\n");
  });

  it("still lists an issue of a copy from an older version, without trashed", async () => {
    const s = await setup();
    await s.run("linear find work");
    const old = copy(s) as unknown as { issues: Record<string, { trashed?: boolean }> };
    for (const one of Object.values(old.issues)) delete one.trashed;
    writeFileSync(
      join(s.home, ".local", "state", "devflow", "acme-app", "issues.json"),
      JSON.stringify(old),
    );
    expect((await s.down("linear find acme-14")).out).toContain("ACME-14");
  });

  it("holds the lock while it reads and writes the copy", async () => {
    const s = await setup();
    const lock = join(s.home, ".local", "state", "devflow", "acme-app", "issues.lock");
    const real = globalThis.fetch;
    const held: boolean[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((...args) => {
      held.push(existsSync(lock));
      return real(...args);
    });
    await s.run("linear find work");
    expect(held).toEqual([true]);
    expect(existsSync(lock)).toBe(false);
  });

  it("needs a word", async () => {
    expect((await (await setup()).run("linear find")).code).toBe(2);
  });
});

describe("linear find with the known key in a title", () => {
  it("prints no piece of it, also with an escape byte right before it", async () => {
    const s = await setup();
    issue(s.world, 14).title = `zebra \x1b${KEY} y`;
    const r = await s.run("linear find zebra");
    expect(r.out).toContain("zebra  ey] y");
    expect(r.out).not.toContain(KEY.slice(1));
  });
});
