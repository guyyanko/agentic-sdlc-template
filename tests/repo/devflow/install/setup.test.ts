// `devflow linear setup` against the fake.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import {
  ACME_CONFIG,
  acmeWorld,
  cleanup,
  type FakeLinear,
  makeProject,
  runCli,
  startFakeLinear,
  uid,
  type World,
} from "../fake/index.ts";

const open: FakeLinear[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(open.splice(0).map((f) => f.close()));
});
afterAll(cleanup);

type Options = {
  labels?: { areas: Record<string, string> };
  linear?: object;
  limits?: object;
};

async function rig(o: Options = {}) {
  const world = acmeWorld();
  const fake = await startFakeLinear(world);
  open.push(fake);
  const config = {
    ...ACME_CONFIG,
    ...(o.limits ? { limits: o.limits } : {}),
    linear: {
      ...ACME_CONFIG.linear,
      labels: { ...ACME_CONFIG.linear.labels, ...o.labels },
      ...o.linear,
    },
  };
  const { cwd, home } = makeProject({ config });
  const env = { DEVFLOW_LINEAR_KEY: "test-key-not-real", DEVFLOW_TIMEOUT_MS: "5000" };
  const run = (...args: string[]) =>
    runCli(main, ["linear", "setup", ...args], { fake, cwd, home, env });
  const sent = (operation: string) => fake.requests.filter((r) => r.operation === operation);
  return {
    world,
    fake,
    cwd,
    home,
    /** A test may change these before a run. */
    env,
    run,
    sent,
    creates: () => sent("SetupLabelCreate"),
    lines: (text: string) => text.split("\n").filter(Boolean),
  };
}

const labelOf = (world: World, name: string) => {
  const found = world.labels.find((l) => l.name === name);
  if (!found) throw new Error(`no label ${name}`);
  return found;
};
const drop = (world: World, ...names: string[]) => {
  world.labels = world.labels.filter((l) => !names.includes(l.name));
};
const extra = (change: Partial<World["labels"][number]>): World["labels"][number] => ({
  id: uid(4, 90),
  name: "extra",
  color: "#888888",
  description: null,
  teamId: uid(1, 1),
  parentId: null,
  isGroup: false,
  retired: false,
  retiredById: null,
  createdAt: "2026-01-01T09:00:00.000Z",
  ...change,
});
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("setup --check", () => {
  it("answers OK and exit 0 when all is there, and sends no change", async () => {
    const r = await rig();
    expect(await r.run("--check")).toEqual({
      code: 0,
      out: "OK setup all labels and states are there\n",
      err: "",
    });
    expect(r.creates()).toEqual([]);
  });

  it("prints a line per missing label and state, REFUSED last, and changes nothing", async () => {
    const r = await rig();
    drop(r.world, "db", "large");
    r.world.states = r.world.states.filter((s) => s.name !== "Done");
    const before = structuredClone(r.world);
    const run = await r.run("--check");
    expect(r.lines(run.out)).toEqual([
      'missing label "large"',
      'missing label "db"',
      'missing state "Done": add it by hand in Linear (the team\'s workflow)',
      "REFUSED setup: 3 missing",
    ]);
    expect(run.code).toBe(1);
    expect(r.creates()).toEqual([]);
    expect(r.world).toEqual(before);
  });

  it("shows at most limits.listItems lines and how many are left", async () => {
    const areas = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`a${i}`, `area-${i}`]));
    const r = await rig({ labels: { areas }, limits: { listItems: 3 } });
    expect(r.lines((await r.run("--check")).out)).toEqual([
      'missing label "area-0"',
      'missing label "area-1"',
      'missing label "area-2"',
      "… and 9 more",
      "REFUSED setup: 12 missing",
    ]);
  });
});

describe("setup", () => {
  it("creates only the missing ones, as team labels with its own ids, and only once", async () => {
    const r = await rig();
    drop(r.world, "db", "large");
    const kept = structuredClone(r.world.labels);
    const run = await r.run();
    expect(run).toMatchObject({ code: 0, out: "OK setup created 2 labels\n" });
    expect(r.lines(run.err)).toEqual(['created label "large"', 'created label "db"']);
    expect(r.world.labels.slice(0, kept.length)).toEqual(kept);
    const added = r.world.labels.slice(kept.length);
    expect(added.map((l) => [l.name, l.teamId, l.parentId])).toEqual([
      ["large", uid(1, 1), null],
      ["db", uid(1, 1), null],
    ]);
    for (const [i, request] of r.creates().entries()) {
      const input = request.variables.input as { id: string };
      expect(input.id).toMatch(V4);
      expect(added[i]?.id).toBe(input.id);
    }
    expect((await r.run()).out).toBe("OK setup nothing to create; all is there\n");
    expect(r.creates()).toHaveLength(2);
  });

  it("uses a label of other capitals as it is, and says so", async () => {
    const r = await rig();
    labelOf(r.world, "web").name = "Web";
    const note = 'label "web": written "Web" in Linear; it is used as it is';
    expect(await r.run("--check")).toMatchObject({
      code: 0,
      out: `${note}\nOK setup all labels and states are there\n`,
    });
    expect(await r.run()).toMatchObject({ code: 0, err: `${note}\n` });
    expect(r.creates()).toEqual([]);
  });

  it("counts a workspace label as there, without a word", async () => {
    const r = await rig();
    labelOf(r.world, "web").teamId = null;
    expect(await r.run()).toEqual({
      code: 0,
      out: "OK setup nothing to create; all is there\n",
      err: "",
    });
    expect(r.creates()).toEqual([]);
  });

  it("does not count another team's label", async () => {
    const r = await rig();
    r.world.teams.push({ id: uid(1, 2), key: "OPS", name: "Ops" });
    labelOf(r.world, "web").teamId = uid(1, 2);
    expect((await r.run()).out).toBe("OK setup created 1 label\n");
    expect(r.creates()).toHaveLength(1);
  });

  it.each([
    [
      "retired",
      { retired: true, retiredById: uid(2, 1) },
      'label "web": retired, restore it in Linear',
    ],
    [
      "a group",
      { isGroup: true },
      'label "web": is a label group, which cannot be put on an issue',
    ],
  ])("reports a label that is %s and never creates it", async (_, change, line) => {
    const r = await rig();
    Object.assign(labelOf(r.world, "web"), change);
    expect(await r.run("--check")).toMatchObject({
      code: 1,
      out: `${line}\nREFUSED setup: 1 missing\n`,
    });
    expect(await r.run()).toEqual({
      code: 1,
      out: "REFUSED setup: 1 missing\n",
      err: `${line}\n`,
    });
    expect(r.creates()).toEqual([]);
  });

  it("reports a name that two labels of the team have", async () => {
    const r = await rig();
    r.world.labels.push(extra({ name: "WEB" }));
    expect((await r.run("--check")).out).toContain('label "web": there 2 times');
    expect(r.creates()).toEqual([]);
  });

  it("creates Group/Name inside the group that is there", async () => {
    const r = await rig({ labels: { areas: { ui: "Area/ui" } } });
    r.world.labels.push(extra({ name: "Area", isGroup: true }));
    expect((await r.run()).out).toBe("OK setup created 1 label\n");
    expect(labelOf(r.world, "ui")).toMatchObject({ parentId: uid(4, 90), teamId: uid(1, 1) });
    expect((await r.run("--check")).code).toBe(0);
  });

  it.each([
    [[], 'label "Area/ui": the group "Area" is missing; make it in Linear, then run setup again'],
    [[extra({ name: "Area" })], 'label "Area/ui": "Area" is a label, not a group'],
    [
      [extra({ name: "Area", isGroup: true, retired: true, retiredById: uid(2, 1) })],
      'label "Area/ui": the group "Area" is retired, restore it in Linear',
    ],
  ])("does not create Group/Name without a usable group (%#)", async (there, line) => {
    const r = await rig({ labels: { areas: { ui: "Area/ui" } } });
    r.world.labels.push(...there);
    const run = await r.run();
    expect(run.err).toContain(line);
    expect(run.out).toBe("REFUSED setup: 1 missing\n");
    expect(r.creates()).toEqual([]);
  });

  it("creates what it can and says FAILED when something is left to do by hand", async () => {
    const r = await rig();
    drop(r.world, "db");
    r.world.states = r.world.states.filter((s) => s.name !== "Done");
    const run = await r.run();
    expect(run.out).toBe("FAILED setup: created 1 label; 1 still missing, listed above\n");
    expect(run.err).toContain('missing state "Done": add it by hand');
    expect(labelOf(r.world, "db")).toBeDefined();
  });

  it("refuses another workspace before anything is changed", async () => {
    const r = await rig();
    drop(r.world, "db");
    r.world.workspace.urlKey = "other";
    expect((await r.run()).out).toBe(
      'REFUSED the key opens the workspace "other", but devflow.config.json names "acme"\n',
    );
    expect(r.creates()).toEqual([]);
  });

  it("fails for a team that is not there", async () => {
    const r = await rig({ linear: { team: "NONE" } });
    expect((await r.run()).out).toBe('FAILED no team with the key "NONE" in Linear\n');
  });

  it.each([[["--force"]], [["--check", "x"]], [["x"]]])("answers %j with exit 2", async (args) => {
    const r = await rig();
    const run = await r.run(...args);
    expect(run.code).toBe(2);
    expect(run.err).toContain("setup takes only --check");
    expect(r.fake.requests).toEqual([]);
  });

  it("is never queued: with Linear away it fails and stores nothing", async () => {
    const r = await rig();
    const run = await runCli(main, ["linear", "setup"], {
      cwd: r.cwd,
      home: r.home,
      env: { DEVFLOW_LINEAR_KEY: "test-key-not-real" },
    });
    expect(run.out).toMatch(/^FAILED Linear cannot be reached/);
    expect(existsSync(join(r.home, ".local/state/devflow/acme-app/queue.json"))).toBe(false);
  });
});

describe("which label or group is meant", () => {
  const workspace = { teamId: null };

  it("takes the team's label before the workspace's of the same name", async () => {
    const r = await rig();
    r.world.labels.push(extra({ name: "Web", ...workspace }));
    // The team's "web" is used, so nothing is odd: not "there 2 times", and no other capitals.
    expect((await r.run("--check")).out).toBe("OK setup all labels and states are there\n");
  });

  it("takes the team's group before the workspace's of the same name", async () => {
    const r = await rig({ labels: { areas: { ui: "Area/ui" } } });
    r.world.labels.push(
      extra({ id: uid(4, 91), name: "Area", isGroup: true, ...workspace }),
      extra({ name: "Area", isGroup: true }),
    );
    expect((await r.run()).out).toBe("OK setup created 1 label\n");
    expect(labelOf(r.world, "ui").parentId).toBe(uid(4, 90));
  });

  it("does not choose between two groups of one name", async () => {
    const r = await rig({ labels: { areas: { ui: "Area/ui" } } });
    r.world.labels.push(
      extra({ id: uid(4, 91), name: "Area", isGroup: true }),
      extra({ name: "Area", isGroup: true }),
    );
    expect((await r.run()).err).toContain('label "Area/ui": the group "Area" is there 2 times');
    expect(r.creates()).toEqual([]);
  });

  it("cuts a long name in its line to 60 characters", async () => {
    const r = await rig({ labels: { areas: { long: "a".repeat(80) } } });
    expect((await r.run("--check")).out).toContain(`missing label "${"a".repeat(59)}…"\n`);
  });
});

describe("setup when something other than an error answer goes wrong", () => {
  it("does not count a label that Linear answers success false for", async () => {
    const r = await rig();
    drop(r.world, "db");
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const operation = JSON.parse(String(init?.body)).operationName;
      if (operation !== "SetupLabelCreate") return real(url, init);
      return Response.json({ data: { issueLabelCreate: { success: false, issueLabel: null } } });
    });
    expect((await r.run()).out).toBe(
      "FAILED setup: created 0 labels, 1 not created: Linear did not do it\n",
    );
  });

  it("passes on an error that is not Linear's instead of counting the label as failed", async () => {
    const r = await rig();
    drop(r.world, "db");
    const out: string[] = [];
    const code = await main(["linear", "setup"], {
      cwd: r.cwd,
      env: {
        HOME: r.home,
        DEVFLOW_LINEAR_KEY: "test-key-not-real",
        DEVFLOW_LINEAR_URL: r.fake.url,
      },
      out: (line) => out.push(line),
      err: () => {
        throw new Error("the note cannot be written");
      },
    });
    expect(out).toEqual(["FAILED unexpected: the note cannot be written"]);
    expect(code).toBe(1);
  });
});

describe("setup after a bad answer", () => {
  const two = async () => {
    const r = await rig();
    drop(r.world, "db", "large");
    return r;
  };
  const named = (r: { world: World }, name: string) =>
    r.world.labels.filter((l) => l.name === name).length;

  it.each(["drop_after", "timeout_after", "partial"] as const)(
    "reads the labels again after %s and does not make the label twice",
    async (kind) => {
      const r = await two();
      if (kind === "timeout_after") r.env.DEVFLOW_TIMEOUT_MS = "1500";
      r.fake.fail({ operation: "SetupLabelCreate", kind });
      expect((await r.run()).out).toBe("OK setup created 2 labels\n");
      expect([named(r, "large"), named(r, "db")]).toEqual([1, 1]);
      expect(r.creates()).toHaveLength(2);
      expect(r.fake.requests.map((q) => q.operation)).toEqual([
        "SetupStates",
        "SetupLabels",
        "SetupLabelCreate",
        "SetupLabels",
        "SetupLabelCreate",
      ]);
    },
  );

  it.each(["timeout_before", "http_500", "graphql_error", "redirect"] as const)(
    "counts a label that %s left unmade, and goes on with the next",
    async (kind) => {
      const r = await two();
      if (kind === "timeout_before") r.env.DEVFLOW_TIMEOUT_MS = "1500";
      r.fake.fail({ operation: "SetupLabelCreate", kind });
      const run = await r.run();
      expect(run.out).toMatch(/^FAILED setup: created 1 label, 1 not created: /);
      expect([named(r, "large"), named(r, "db")]).toEqual([0, 1]);
      expect(r.creates()).toHaveLength(2);
    },
  );

  it.each([
    ["rate_limit", "too many requests"],
    ["forbidden", "this key may not do that"],
  ] as const)("stops at %s and says how many were not made", async (kind, why) => {
    const r = await two();
    r.fake.fail({ operation: "SetupLabelCreate", kind });
    const run = await r.run();
    expect(run.out).toMatch(/^FAILED setup: created 0 labels, 2 not created: /);
    expect(run.out).toContain(why);
    expect(r.creates()).toHaveLength(1);
  });

  it("stops and says it is not known when the labels cannot be read again", async () => {
    const r = await two();
    r.fake.fail({ operation: "SetupLabelCreate", kind: "drop_after" });
    r.fake.before("SetupLabelCreate", () =>
      r.fake.fail({ operation: "SetupLabels", kind: "http_500" }),
    );
    expect((await r.run()).out).toBe(
      'FAILED setup: created 0 labels; not known whether "large" was made; run setup again\n',
    );
    expect(r.creates()).toHaveLength(1);
  });

  it("counts a label that someone else made in the meantime as there, not as failed", async () => {
    const r = await rig();
    drop(r.world, "db");
    r.fake.before("SetupLabelCreate", (world) => world.labels.push(extra({ name: "db" })));
    expect(await r.run()).toMatchObject({
      code: 0,
      out: "OK setup nothing to create; all is there\n",
    });
    expect(named(r, "db")).toBe(1);
  });
});
