// An issue that is in Linear's trash, or archived: `show` says so and `claim` refuses it.
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import { runCli } from "../fake/index.ts";
import { asked, list, queue, rejected, withRig } from "./helpers.ts";

const rigged = withRig();

const ARCHIVED_AT = "2026-01-06T09:00:00.000Z";
const CLAIM = ["claim", "ACME-14", "--kind", "feat", "--area", "web"];
const DELETED_LINE = "deleted: yes, it is in Linear's trash";
const NOTE = "note: ACME-14 is deleted in Linear\n";

/** ACME-14 as the person's trial found a deleted issue: trashed and archived. */
function trash(number = 14) {
  const issue = rigged().issue(number);
  Object.assign(issue, { trashed: true, archivedAt: ARCHIVED_AT });
  issue.description = "## Spec\nMade-up text.\n";
  return issue;
}
const archive = (number = 14) => Object.assign(rigged().issue(number), { archivedAt: ARCHIVED_AT });

/** The copy, as `find` leaves it, then Linear away. */
async function fromCopy(change: (issue: Record<string, unknown>) => void = () => {}) {
  const t = rigged();
  expect((await list(t, "find", "work")).code).toBe(0);
  const copy = t.state<{ issues: Record<string, Record<string, unknown>> }>("issues");
  for (const one of Object.values(copy.issues)) change(one);
  writeFileSync(t.stateFile("issues"), JSON.stringify(copy));
  // With no fake given, nothing listens at Linear's address.
  return runCli(main, ["linear", "show", "ACME-14"], { cwd: t.cwd, home: t.home, env: t.env });
}

describe("show of an issue that is deleted or archived", () => {
  it("says as its second line that it is in the trash, and not that it is archived", async () => {
    trash();
    const r = await list(rigged(), "show", "ACME-14");
    expect(r.lines[1]).toBe(DELETED_LINE);
    expect(r.lines).not.toContain("archived: yes");
    expect(r.lines[2]).toBe("state: Todo");
  });

  it("says as its second line that it is archived", async () => {
    archive();
    const r = await list(rigged(), "show", "ACME-14");
    expect(r.lines[1]).toBe("archived: yes");
    expect(r.out).not.toContain("deleted");
  });

  it("says neither for any other issue", async () => {
    const r = await list(rigged(), "show", "ACME-14");
    expect(r.lines[1]).toBe("state: Todo");
    expect(r.out).not.toMatch(/deleted|archived/);
  });

  it.each([["Spec"], ["body"]])("still answers show ID %s, with a note on stderr", async (what) => {
    trash();
    const r = await list(rigged(), "show", "ACME-14", what);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(what === "body" ? /^full text: / : /Made-up text/);
    expect(r.err).toBe(NOTE);
  });

  it.each([["Spec"], ["body"]])("gives no note for show ID %s of an archived one", async (what) => {
    archive().description = "## Spec\nMade-up text.\n";
    const r = await list(rigged(), "show", "ACME-14", what);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
  });

  it("says it from the local copy when the copy knows it", async () => {
    trash();
    const r = await fromCopy();
    expect(r.out.split("\n")[0]).toMatch(/^from the copy of /);
    expect(r.out.split("\n")[2]).toBe(DELETED_LINE);
  });

  it("reads a copy from an older version, without the field, as not deleted", async () => {
    trash();
    const r = await fromCopy((one) => {
      delete one.trashed;
    });
    expect(r.code).toBe(0);
    expect(r.out.split("\n")[2]).toBe("archived: yes");
    expect(r.out).not.toContain("deleted");
  });

  it("keeps in the copy that an issue is not deleted as false", async () => {
    const t = rigged();
    await list(t, "find", "work");
    const copy = t.state<{ issues: Record<string, { trashed?: boolean }> }>("issues");
    expect(copy.issues[t.issue(14).id]?.trashed).toBe(false);
  });
});

describe("claim of an issue that is deleted or archived", () => {
  it.each([
    ["deleted", trash, "REFUSED ACME-14 is deleted in Linear\n"],
    ["archived", archive, "REFUSED ACME-14 is archived in Linear; restore it there first\n"],
  ])("is refused with nothing sent when it is %s, also with --again", async (_name, make, why) => {
    const t = rigged();
    make();
    for (const more of [[], ["--again"]]) {
      const r = await t.run(...CLAIM, ...more);
      expect(r.out).toBe(why);
      expect(r.code).toBe(1);
    }
    expect(asked(t, "ClaimIssue")).toEqual([]);
    expect(t.writes()).toEqual([]);
    expect(queue(t)).toEqual([]);
    expect(t.issue(14).assigneeId).toBeNull();
  });

  it("claims the same issue once it is neither (positive control)", async () => {
    const t = rigged();
    Object.assign(trash(), { trashed: false, archivedAt: null });
    expect((await t.run(...CLAIM)).code).toBe(0);
    expect(asked(t, "ClaimIssue")).toHaveLength(1);
  });
});

const ARCHIVED = "REFUSED ACME-14 is archived in Linear; restore it there first\n";

/** Every option of `set`, alone and next to a blocker. `body=` gets the file of `show ID body`. */
const CHANGES: [string, string[]][] = [
  ["state=", ["state=inReview"]],
  ["state= from=", ["state=inReview", "from=todo"]],
  ["state= holder=", ["state=inReview", "holder=me"]],
  ["+label", ["+web"]],
  ["-label", ["-work-package"]],
  ["assignee=me", ["assignee=me"]],
  ["assignee=none", ["assignee=none"]],
  ["body=", ["body="]],
  ["section=", ["section=plan.md"]],
  ["blocked-by=", ["blocked-by=ACME-3"]],
  ["+label blocked-by=", ["+web", "blocked-by=ACME-3"]],
  ["section= blocked-by=", ["section=plan.md", "blocked-by=ACME-3"]],
];

/** The arguments of a change, with its files written. */
async function prepared(args: string[]): Promise<string[]> {
  const t = rigged();
  t.file("plan.md", "## Plan\nSteps\n");
  if (!args.includes("body=")) return args;
  const shown = await t.run("show", "ACME-14", "body");
  const file = /^full text: (.+)$/m.exec(shown.out)?.[1] as string;
  writeFileSync(file, "A made-up new text\n");
  return args.map((a) => (a === "body=" ? `body=${file}` : a));
}

const asItWas = () => {
  const { stateId, labelIds, assigneeId, description } = rigged().issue(14);
  return { stateId, labelIds: [...labelIds], assigneeId, description };
};

describe("set of an issue that is archived", () => {
  it.each(CHANGES)("is refused with nothing sent or queued: %s", async (_, change) => {
    const t = rigged();
    const args = await prepared(change);
    archive();
    const before = asItWas();
    const relations = t.world.relations.length;
    const r = await t.run("set", "ACME-14", ...args);
    expect(r).toMatchObject({ out: ARCHIVED, code: 1 });
    expect(t.writes()).toEqual([]);
    expect(queue(t)).toEqual([]);
    expect(asItWas()).toEqual(before);
    expect(t.world.relations).toHaveLength(relations);
  });

  it.each(CHANGES)("is made once it is not archived (positive control): %s", async (_, change) => {
    const t = rigged();
    const args = await prepared(change);
    const r = await t.run("set", "ACME-14", ...args);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toMatch(/^OK ACME-14 /);
  });

  it.each(CHANGES)("calls a deleted one deleted, not archived: %s", async (_, change) => {
    const t = rigged();
    const args = await prepared(change);
    trash();
    const r = await t.run("set", "ACME-14", ...args);
    expect(r.out).toBe("REFUSED ACME-14 is deleted in Linear\n");
    expect(t.writes()).toEqual([]);
    expect(queue(t)).toEqual([]);
  });

  it("says that it is archived, not that the text changed, for body= from an old file", async () => {
    const t = rigged();
    const args = await prepared(["body="]);
    Object.assign(archive(), { description: "A person wrote this" });
    expect((await t.run("set", "ACME-14", ...args)).out).toBe(ARCHIVED);
  });

  it.each([
    ["a section", ["section=plan.md"]],
    ["a blocker", ["blocked-by=ACME-3"]],
  ])("is refused when %s that waited is sent", async (_, change) => {
    const t = rigged();
    const args = await prepared(change);
    // The workspace is remembered, so that the change can wait.
    expect((await t.run("set", "ACME-16", "+web")).code).toBe(0);
    // A blocker waits with Linear away. A section reads Linear first, so it waits when the update
    // gets no answer and the look after it fails.
    const blocker = change[0]?.startsWith("blocked-by");
    if (!blocker) {
      t.fake.before("WriteIssueUpdate", () => {
        t.fake.fail({ operation: "WriteReadIssue", kind: "http_500" });
      });
      t.fake.fail({ operation: "WriteIssueUpdate", kind: "timeout_before" });
    }
    const waits = blocker ? t.away : t.run;
    expect((await waits("set", "ACME-14", ...args)).out).toMatch(/^OK ACME-14 queued: /);
    archive();
    t.fake.requests.length = 0;
    await t.run("set", "ACME-16", "-web");
    expect(queue(t)).toEqual([]);
    expect(rejected(t)).toMatchObject([
      { why: "ACME-14 is archived in Linear; restore it there first" },
    ]);
    expect(asked(t, "WriteRelationCreate")).toEqual([]);
    expect(t.issue(14).description).toBeNull();
  });
});

describe("a blocker that Linear asks to send later", () => {
  const CREATE = "WriteRelationCreate";
  const SET = ["set", "ACME-14", "blocked-by=ACME-3"];
  const busy = (retryAfterSec: number, times = 1) =>
    rigged().fake.fail({ operation: CREATE, kind: "rate_limit", retryAfterSec, times });
  const looksAndSends = () =>
    rigged()
      .fake.requests.map((r) => r.operation)
      .filter((o) => o === CREATE || o === "WriteBlockers");
  const WHY = [
    ["archived", archive, "ACME-14 is archived in Linear; restore it there first"],
    ["deleted", trash, "ACME-14 is deleted in Linear"],
  ] as const;

  it("is sent again after a new look at the issue (positive control)", async () => {
    const t = rigged();
    busy(0);
    expect((await t.run(...SET)).out).toBe("OK ACME-14 blocked by ACME-3\n");
    expect(looksAndSends()).toEqual(["WriteBlockers", CREATE, "WriteBlockers", CREATE]);
  });

  it.each(WHY)("is not sent again to an issue that is %s during the wait", async (_, make, why) => {
    const t = rigged();
    const before = t.world.relations.length;
    t.fake.before(CREATE, () => void make());
    busy(0);
    const r = await t.run(...SET);
    expect(r).toMatchObject({ out: `REFUSED ${why}\n`, code: 1 });
    expect(looksAndSends()).toEqual(["WriteBlockers", CREATE, "WriteBlockers"]);
    expect(t.world.relations).toHaveLength(before);
    expect(queue(t)).toEqual([]);
  });

  it.each(WHY)(
    "is dropped, when it waited, for an issue %s in that moment",
    async (_, make, why) => {
      const t = rigged();
      const before = t.world.relations.length;
      expect((await t.run("set", "ACME-16", "+web")).code).toBe(0);
      expect((await t.away(...SET)).out).toMatch(/^OK ACME-14 queued: /);
      t.fake.before(CREATE, () => void make());
      busy(0);
      const flush = await t.run("set", "ACME-16", "-web");
      expect(flush.err).not.toContain("sent 1 waiting change");
      expect(rejected(t)).toMatchObject([{ why }]);
      expect(queue(t)).toEqual([]);
      expect(t.world.relations).toHaveLength(before);
    },
  );

  it("is sent once when the wait is longer than maxWaitSec", async () => {
    const t = rigged();
    busy(21);
    const r = await t.run(...SET);
    expect(r.out).toMatch(/^FAILED Linear says there were too many requests/);
    expect(looksAndSends()).toEqual(["WriteBlockers", CREATE]);
  });

  it("waits only once", async () => {
    const t = rigged();
    busy(0, 3);
    const r = await t.run(...SET);
    expect(r.out).toMatch(/^FAILED Linear says there were too many requests/);
    expect(looksAndSends().filter((o) => o === CREATE)).toHaveLength(2);
  });
});

/** Every change of `CHANGES`, with ACME-3 as its blocker. */
const WITH_BLOCKER: [string, string[]][] = CHANGES.map(([name, args]) => [
  name,
  args.some((a) => a.startsWith("blocked-by=")) ? args : [...args, "blocked-by=ACME-3"],
]);

const GONE = [
  ["deleted", () => void trash(3), "ACME-3 is deleted in Linear"],
  ["archived", () => void archive(3), "ACME-3 is archived in Linear; restore it there first"],
] as const;

describe.each(GONE)("set blocked-by= with a blocker that is %s", (_name, gone, why) => {
  it.each(WITH_BLOCKER)("is refused, and nothing is changed: %s", async (_, change) => {
    const t = rigged();
    const args = await prepared(change);
    gone();
    const before = asItWas();
    const relations = t.world.relations.length;
    const r = await t.run("set", "ACME-14", ...args);
    expect(r).toMatchObject({ out: `REFUSED ${why}\n`, code: 1 });
    expect(t.writes()).toEqual([]);
    expect(queue(t)).toEqual([]);
    expect(asItWas()).toEqual(before);
    expect(t.world.relations).toHaveLength(relations);
  });

  it("is named by its identifier when it was given by its UUID", async () => {
    gone();
    const r = await rigged().run("set", "ACME-14", `blocked-by=${rigged().issue(3).id}`);
    expect(r.out).toBe(`REFUSED ${why}\n`);
  });

  it("is refused for a pair that is there already", async () => {
    gone();
    const r = await rigged().run("set", "ACME-10", "blocked-by=ACME-3");
    expect(r.out).toBe(`REFUSED ${why}\n`);
  });

  it("goes to the rejected list when it waited", async () => {
    const t = rigged();
    expect((await t.run("set", "ACME-16", "+web")).code).toBe(0);
    expect((await t.away("set", "ACME-14", "blocked-by=ACME-3")).out).toMatch(/ queued: /);
    gone();
    await t.run("set", "ACME-16", "-web");
    expect(queue(t)).toEqual([]);
    expect(rejected(t)).toMatchObject([{ why }]);
    expect(asked(t, "WriteRelationCreate")).toEqual([]);
  });

  it("is not sent again when that happened during a wait", async () => {
    const t = rigged();
    const relations = t.world.relations.length;
    t.fake.before("WriteRelationCreate", gone);
    t.fake.fail({ operation: "WriteRelationCreate", kind: "rate_limit", retryAfterSec: 0 });
    const r = await t.run("set", "ACME-14", "blocked-by=ACME-3");
    expect(r).toMatchObject({ out: `REFUSED ${why}\n`, code: 1 });
    expect(asked(t, "WriteRelationCreate")).toHaveLength(1);
    expect(t.world.relations).toHaveLength(relations);
  });

  it("is refused for new --blocked-by, after the issue is made", async () => {
    const t = rigged();
    gone();
    const relations = t.world.relations.length;
    const file = t.file("note.md", "A made-up note\n");
    const r = await t.run(
      ...["new", "Made-up thing", "--type", "task", "--body", file, "--blocked-by", "ACME-3"],
    );
    expect(r.out).toMatch(/^FAILED ACME-\d+ was created, but the blocker ACME-3 was not set: /);
    expect(r.out).toContain(why);
    expect(t.world.relations).toHaveLength(relations);
  });

  it("is still refused in the send when the look before the change fails", async () => {
    const t = rigged();
    gone();
    t.fake.fail({ operation: "WriteReadIssue", kind: "http_500" });
    const r = await t.run("set", "ACME-14", "+web", "blocked-by=ACME-3");
    expect(r.out).toBe(`FAILED ACME-14 was changed, but the blocker ACME-3 was not set: ${why}\n`);
  });
});

describe("set blocked-by= with a blocker that is there", () => {
  it.each(WITH_BLOCKER)("is made (positive control): %s", async (_, change) => {
    const t = rigged();
    const args = await prepared(change);
    const r = await t.run("set", "ACME-14", ...args);
    expect(r.out, r.err).toMatch(/^OK ACME-14 .*blocked by ACME-3\n$/);
  });

  it("makes the issue of new --blocked-by wait for it (positive control)", async () => {
    const t = rigged();
    const file = t.file("note.md", "A made-up note\n");
    const r = await t.run(
      ...["new", "Made-up thing", "--type", "task", "--body", file, "--blocked-by", "ACME-3"],
    );
    expect(r.out).toMatch(/^OK ACME-\d+ created /);
  });

  it.each([
    ["no look for a blocker alone", ["blocked-by=ACME-3"], 0],
    ["one look more next to another change", ["+web", "blocked-by=ACME-3"], 2],
    ["no look more without a blocker", ["+web"], 1],
  ])("takes %s", async (_name, args, reads) => {
    const t = rigged();
    expect((await t.run("set", "ACME-14", ...args)).code).toBe(0);
    expect(asked(t, "WriteReadIssue")).toHaveLength(reads);
  });

  it("names the blocked issue first when both are deleted", async () => {
    trash();
    trash(3);
    const r = await rigged().run("set", "ACME-14", "blocked-by=ACME-3");
    expect(r.out).toBe("REFUSED ACME-14 is deleted in Linear\n");
  });

  it("lets a relation stand that arrived before the blocker was deleted", async () => {
    const t = rigged();
    t.fake.before("WriteRelationCreate", () => {
      t.fake.before("WriteBlockers", () => void trash(3));
    });
    t.fake.fail({ operation: "WriteRelationCreate", kind: "timeout_after" });
    const r = await t.run("set", "ACME-14", "blocked-by=ACME-3");
    expect(r.out).toBe("OK ACME-14 blocked by ACME-3\n");
    expect(t.issue(3).trashed).toBe(true);
  });
});
