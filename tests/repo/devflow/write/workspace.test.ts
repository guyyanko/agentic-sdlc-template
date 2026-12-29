// The settings name the workspace "acme". Here the key opens another one, "other", which has a team
// ACME and issues of the same numbers. Nothing may be written there, and no work chosen from there.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import { connect, sendWrite, updateNow } from "../../../../scripts/devflow/linear/write.ts";
import { context } from "../core/helpers.ts";
import { ACME_CONFIG, cleanup, runCli, uid, type World } from "../fake/index.ts";
import { list, queue } from "../work/helpers.ts";
import { type Rig, rig } from "./helpers.ts";

let t: Rig;
beforeEach(async () => {
  t = await rig();
  t.file("note.md", "A made-up note");
  t.file("plan.md", "## Plan\nSteps\n");
  t.world.documents.push({
    id: uid(10, 1),
    title: "Notes",
    content: "Old text\n",
    projectId: uid(6, 1),
    issueId: null,
    creatorId: uid(2, 1),
    createdAt: "2026-01-05T09:00:00.000Z",
    updatedAt: "2026-01-05T09:00:00.000Z",
    archivedAt: null,
  });
});
afterEach(async () => {
  await t.fake.close();
  cleanup();
});

const OTHER = 'REFUSED the key opens the workspace "other", but devflow.config.json names "acme"\n';
const NO_NAME =
  'REFUSED devflow.config.json names no workspace; set linear.workspace to "acme" if that is the right one\n';

const WRITES: [string, string[]][] = [
  [
    "new",
    ["new", "Made-up thing", "--type", "task", "--body", "note.md", "--blocked-by", "ACME-3"],
  ],
  ["set state=", ["set", "ACME-14", "state=Done"]],
  ["set +label", ["set", "ACME-14", "+web"]],
  ["set -label", ["set", "ACME-14", "-work-package"]],
  ["set blocked-by=", ["set", "ACME-14", "blocked-by=ACME-3"]],
  ["set assignee=", ["set", "ACME-14", "assignee=me"]],
  ["set body=", ["set", "ACME-14", "body=BODY"]],
  ["set section=", ["set", "ACME-14", "section=plan.md"]],
  ["comment", ["comment", "ACME-14", "note.md"]],
  ["doc put, new", ["doc", "put", "Harbor", "Fresh", "note.md"]],
  ["doc put, existing", ["doc", "put", "Harbor", "Notes", "DOC"]],
  ["project create", ["project", "create", "Pier", "--body", "note.md"]],
  ["project update", ["project", "update", "Harbor", "note.md"]],
  ["project milestone", ["project", "milestone", "Harbor", "M9"]],
  ["project start", ["project", "start", "Lagoon"]],
  ["project complete", ["project", "complete", "Lagoon"]],
  ["claim", ["claim", "ACME-14", "--kind", "feat", "--area", "web"]],
];
const PICKS: [string, string[]][] = [
  ["next", ["next"]],
  ["board", ["board"]],
  ["board mine", ["board", "mine"]],
  ["board inflight", ["board", "inflight"]],
  ["board needs", ["board", "needs"]],
];

/** Read with the right key what `body=` and `doc put` are sent from. */
async function prepare(args: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const arg of args) {
    if (arg === "body=BODY") {
      const shown = await t.run("show", "ACME-14", "body");
      const file = /^full text: (.+)$/m.exec(shown.out)?.[1] as string;
      writeFileSync(file, "New text\n");
      out.push(`body=${file}`);
    } else if (arg === "DOC") {
      expect((await t.run("doc", "get", "Harbor", "Notes", "got.md")).code).toBe(0);
      out.push("got.md");
    } else out.push(arg);
  }
  return out;
}

/** Fills the cache of names with what the right workspace holds. */
async function warm(): Promise<void> {
  for (const args of [
    ["set", "ACME-11", "state=Todo", "+web"],
    ["new", "Warm up", "--type", "task", "--kind", "feat", "--area", "web"],
    ["project", "milestone", "Harbor", "Warm"],
    ["claim", "ACME-16", "--kind", "feat", "--area", "web"],
  ]) {
    const done = await t.run(...args);
    expect(done.code, `${done.out}${done.err}`).toBe(0);
  }
}

const toOther = () => {
  t.world.workspace = { id: uid(0, 2), name: "Other", urlKey: "other" };
};
/** The same, without any of the labels, states and projects that the settings name. */
const toBare = () => {
  toOther();
  t.world.labels = [];
  t.world.states = t.world.states.map((s) => ({ ...s, name: `Other ${s.name}` }));
  t.world.projects = [];
  t.world.milestones = [];
};
const snapshot = (w: World) => JSON.stringify(w);
const asked = (from: number) => t.fake.requests.slice(from).map((r) => r.operation);
const settings = (linear: Record<string, unknown>) =>
  writeFileSync(
    join(t.cwd, "devflow.config.json"),
    JSON.stringify({ ...ACME_CONFIG, linear: { ...ACME_CONFIG.linear, ...linear } }),
  );
const unnamed = () => settings({ workspace: undefined });
/** What is remembered of the names, as it lies in the file. */
const cache = () => JSON.stringify(t.state("ids"));

/** The same for a wrong key, which also leaves the cached ids as they were. */
async function refusedForOther(args: string[]): Promise<void> {
  const kept = cache();
  await refused(args, OTHER);
  expect(cache()).toBe(kept);
}

/** Runs the command and says that it was refused with `line` after one question, changing nothing. */
async function refused(args: string[], line: string): Promise<void> {
  const before = snapshot(t.world);
  const from = t.fake.requests.length;
  const run = await list(t, ...args);
  expect(run.out).toBe(line);
  expect(run.code).toBe(1);
  expect(asked(from)).toEqual(["IdsOrganization"]);
  expect(snapshot(t.world)).toBe(before);
  expect(queue(t)).toEqual([]);
}

const SLOW = { timeout: 30_000 };

describe("a key of another workspace", SLOW, () => {
  // The positive control: with the right key each of these reaches Linear and does its work.
  it.each([...WRITES, ...PICKS])("%s works with the right key", async (_, args) => {
    const run = await list(t, ...(await prepare(args)));
    expect(run.code, `${run.out}${run.err}`).toBe(0);
  });

  it.each([...WRITES, ...PICKS])("%s is refused with nothing remembered", async (_, args) => {
    const sent = await prepare(args);
    toOther();
    await refusedForOther(sent);
  });

  it.each([...WRITES, ...PICKS])("%s is refused with a filled cache", async (_, args) => {
    await warm();
    const sent = await prepare(args);
    toOther();
    await refusedForOther(sent);
  });

  it.each([...WRITES, ...PICKS])(
    "%s says so also where the names of the settings are not there",
    async (_, args) => {
      const sent = await prepare(args);
      toBare();
      await refusedForOther(sent);
    },
  );

  it("setup says so before it looks for the team", async () => {
    toOther();
    t.world.teams = [];
    for (const args of [["setup"], ["setup", "--check"]]) {
      expect((await t.run(...args)).out).toBe(OTHER);
    }
  });

  it("leaves the cached ids of the right workspace also after commands that only read", async () => {
    await warm();
    const kept = cache();
    toOther();
    t.world.projects = t.world.projects.map((p) => ({ ...p, id: p.id.replace(/^0/, "f") }));
    await list(t, "project", "milestones", "Harbor");
    await list(t, "doc", "get", "Harbor", "Notes", "read.md");
    expect(t.fake.requests.map((r) => r.operation)).toContain("IdsProjects");
    expect(cache()).toBe(kept);
  });
});

describe("settings that name no workspace", SLOW, () => {
  it.each(WRITES)("refuse %s and name the workspace of the key", async (_, args) => {
    const sent = await prepare(args);
    unnamed();
    await refused(sent, NO_NAME);
  });

  it.each(PICKS)("leave %s working", async (_, args) => {
    unnamed();
    const run = await list(t, ...args);
    expect(run.code, `${run.out}${run.err}`).toBe(0);
  });

  it("refuse setup, and leave setup --check working", async () => {
    unnamed();
    t.world.labels = t.world.labels.filter((l) => l.name !== "db");
    expect((await t.run("setup")).out).toBe(NO_NAME);
    expect(t.world.labels.map((l) => l.name)).not.toContain("db");
    const checked = await list(t, "setup", "--check");
    expect(checked.out).toContain("REFUSED setup: 1 missing\n");
  });

  it("make check answer OK and name the value to set", async () => {
    unnamed();
    const run = await runCli(main, ["check"], {
      fake: t.fake,
      cwd: t.cwd,
      home: t.home,
      env: t.env,
    });
    expect(run.out).toMatch(/^OK check workspace acme, /);
    expect(run.err).toBe(
      'note: devflow.config.json names no workspace, so nothing can be written; set linear.workspace to "acme"\n',
    );
  });
});

const COMMENT = ["comment", "ACME-14", "note.md"];
const bodies = () => t.world.comments.map((c) => c.body);

describe("a workspace question that is not answered", SLOW, () => {
  it("queues a comment on a timeout; the next command with the right key sends it once", async () => {
    await warm();
    t.fake.fail({ operation: "IdsOrganization", kind: "timeout_before" });
    const from = t.fake.requests.length;
    const run = await t.run(...COMMENT);
    expect(run.out).toMatch(/^OK ACME-14 queued: /);
    expect(asked(from)).toEqual(["IdsOrganization"]);
    expect(queue(t)).toMatchObject([{ workspace: uid(0, 1), attempted: false }]);
    await list(t, "board");
    await list(t, "board");
    expect(bodies()).toEqual(["A made-up note"]);
    expect(queue(t)).toEqual([]);
  });

  it("leaves what it queued alone when the next key is the wrong one", async () => {
    await warm();
    t.fake.fail({ operation: "IdsOrganization", kind: "http_500" });
    expect((await t.run(...COMMENT)).out).toMatch(/^OK ACME-14 queued: /);
    toOther();
    const next = await t.run(...COMMENT);
    expect(next.err).toBe("1 waiting change for another workspace, left alone\n");
    expect(next.out).toBe(OTHER);
    expect(bodies()).toEqual([]);
    expect(queue(t)).toHaveLength(1);
  });

  it("is asked once by a command with two writes, and neither is sent", async () => {
    await warm();
    const issues = t.world.issues.length;
    // Once only: a second question would be answered, and then something could be sent.
    t.fake.fail({ operation: "IdsOrganization", kind: "http_500" });
    const from = t.fake.requests.length;
    const run = await t.run("new", "Later", "--type", "task", "--blocked-by", "ACME-3");
    expect(run.out).toMatch(/^OK [0-9a-f-]{36} queued: /);
    expect(asked(from)).toEqual(["IdsOrganization"]);
    expect(queue(t)).toHaveLength(2);
    expect(t.world.issues).toHaveLength(issues);
  });

  it("is asked once by a command with two writes that are sent", async () => {
    await warm();
    const from = t.fake.requests.length;
    const run = await t.run("new", "Now", "--type", "task", "--blocked-by", "ACME-3");
    expect(run.code).toBe(0);
    expect(asked(from).filter((o) => o === "IdsOrganization")).toEqual(["IdsOrganization"]);
  });

  it("queues nothing when no workspace is remembered", async () => {
    t.fake.fail({ operation: "IdsOrganization", kind: "http_500" });
    const run = await t.run(...COMMENT);
    expect(run.out).toMatch(/^FAILED nothing was queued or changed: Linear failed/);
    expect(queue(t)).toEqual([]);
    expect(bodies()).toEqual([]);
  });

  it("refuses, and queues nothing, when the settings name no workspace", async () => {
    await warm();
    unnamed();
    const run = await t.away(...COMMENT);
    expect(run.out).toBe(NO_NAME);
    expect(queue(t)).toEqual([]);
  });

  it("refuses when the remembered workspace is not the one the settings now name", async () => {
    await warm();
    settings({ workspace: "elsewhere" });
    const run = await t.away(...COMMENT);
    expect(run.out).toBe(
      'REFUSED the key opens the workspace "acme", but devflow.config.json names "elsewhere"\n',
    );
    expect(queue(t)).toEqual([]);
  });

  it("is not answered from what a wrong key saw: the right workspace stays remembered", async () => {
    await warm();
    toOther();
    expect((await t.run(...COMMENT)).out).toBe(OTHER);
    expect((await t.away(...COMMENT)).out).toMatch(/^OK ACME-14 queued: /);
    expect(queue(t)).toMatchObject([{ workspace: uid(0, 1) }]);
  });

  it.each([
    ["claim", ["claim", "ACME-14", "--kind", "feat", "--area", "web"]],
    ["set assignee=", ["set", "ACME-14", "assignee=me"]],
    ["project start", ["project", "start", "Lagoon"]],
    ["project complete", ["project", "complete", "Lagoon"]],
  ])("fails %s as before, with nothing queued", async (_, args) => {
    await warm();
    t.fake.fail({ operation: "IdsOrganization", kind: "http_500" });
    const before = snapshot(t.world);
    const run = await t.run(...args);
    expect(run.out).toMatch(/^FAILED nothing was queued or changed: Linear failed/);
    expect(snapshot(t.world)).toBe(before);
    expect(queue(t)).toEqual([]);
  });

  it("fails setup as before", async () => {
    const run = await t.away("setup");
    expect(run.out).toMatch(/^FAILED Linear cannot be reached/);
    expect(queue(t)).toEqual([]);
  });
});

describe("a flush", SLOW, () => {
  /** A comment that waits, and the same one stored for the workspace that the wrong key opens. */
  async function two(): Promise<void> {
    await warm();
    await t.away(...COMMENT);
    const [own] = queue(t) as Record<string, unknown>[];
    const theirs = { ...own, entry: "e2", workspace: uid(0, 2), clientId: uid(12, 1) };
    writeFileSync(t.stateFile("queue"), JSON.stringify([own, theirs]));
  }
  const writes = (from: number) => asked(from).filter((o) => /Create|Update/.test(o));

  it("with a wrong key sends nothing, also not what was stored for that workspace", async () => {
    await two();
    toOther();
    const from = t.fake.requests.length;
    const run = await list(t, "board");
    expect(run.err).toBe("2 waiting changes for another workspace, left alone\n");
    expect(run.out).toBe(OTHER);
    expect(writes(from)).toEqual([]);
    expect(queue(t)).toHaveLength(2);
  });

  it("with the right key sends its own and leaves the other", async () => {
    await two();
    const run = await list(t, "board");
    expect(run.err).toBe(
      "1 waiting change for another workspace, left alone\nsent 1 waiting change\n",
    );
    expect(bodies()).toEqual(["A made-up note"]);
    expect(queue(t)).toMatchObject([{ entry: "e2" }]);
  });

  it("without a name in the settings sends nothing and says why", async () => {
    await two();
    unnamed();
    const from = t.fake.requests.length;
    const run = await list(t, "board");
    expect(run.err).toBe(
      '2 waiting changes not sent: devflow.config.json names no workspace; set linear.workspace to "acme" if that is the right one\n',
    );
    expect(writes(from)).toEqual([]);
    expect(queue(t)).toHaveLength(2);
  });
});

// Asked directly, as a later command would ask: the command's own comparison is not in the way.
describe("sendWrite and updateNow", SLOW, () => {
  const direct = () => {
    const ctx = context(t.cwd, { ...t.env, HOME: t.home, DEVFLOW_LINEAR_URL: t.fake.url });
    return { ctx, ...connect(ctx) };
  };

  it("sendWrite refuses a key of another workspace and stores nothing", async () => {
    toOther();
    const { ctx, client, ids } = direct();
    const write = {
      op: "commentCreate" as const,
      ref: "ACME-14",
      what: "comment",
      input: { issueId: "ACME-14", body: "A made-up note" },
      clientId: uid(12, 1),
    };
    await expect(sendWrite(ctx, client, ids, write)).rejects.toThrow(
      'the key opens the workspace "other", but devflow.config.json names "acme"',
    );
    expect(bodies()).toEqual([]);
    expect(queue(t)).toEqual([]);
  });

  it("updateNow refuses a key of another workspace before it reads anything else", async () => {
    toOther();
    const { ctx, client, ids } = direct();
    let built = 0;
    const update = updateNow(ctx, client, ids, async () => {
      built += 1;
      return { ref: "ACME-14", id: "ACME-14", input: { stateId: uid(3, 5) } };
    });
    await expect(update).rejects.toThrow('the key opens the workspace "other"');
    expect(built).toBe(0);
    expect(t.issue(14).stateId).toBe(uid(3, 2));
  });
});
