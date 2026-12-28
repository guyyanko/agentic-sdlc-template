// A status or a label is changed at once or not at all, and `from=` changes a status only while it
// is still the expected one. A person may have changed the issue in the meantime.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACME_CONFIG, uid } from "../fake/index.ts";
import { ADA, GRACE, type Rig } from "../write/helpers.ts";
import { asked, labelId, queue, rejected, withRig } from "./helpers.ts";

const rigged = withRig();
const SLOW = { timeout: 30_000 };

const TODO = uid(3, 2);
const IN_PROGRESS = uid(3, 3);
const IN_REVIEW = uid(3, 4);
const DONE = uid(3, 5);
const UPDATE = "WriteIssueUpdate";
const LOOK = "WriteLookIssue";
const NOTHING = /^FAILED nothing was queued or changed: /;
const OLDER = "FAILED older changes are still waiting to be sent; nothing was changed\n";
const NOT_ARRIVED =
  "FAILED the change to ACME-14 did not arrive; look with devflow linear show ACME-14 before you repeat it\n";
const NOT_KNOWN =
  "FAILED it is not known whether the change to ACME-14 arrived; look with devflow linear show ACME-14\n";

const updates = (t: Rig) => asked(t, UPDATE).map((r) => r.variables.input);
const has = (t: Rig, name: string) => t.issue(14).labelIds.includes(labelId(t.world, name));
const texts = (t: Rig) => {
  t.file("note.md", "A made-up note");
  t.file("plan.md", "## Plan\nSteps\n");
};

/** One change of each kind, so that the names are remembered and Linear can then be away. */
async function warm(t: Rig): Promise<void> {
  texts(t);
  for (const state of ["inReview", "done", "inProgress", "todo"]) {
    const run = await t.run("set", "ACME-16", `state=${state}`, "+web", "-db");
    expect(run.code, run.out).toBe(0);
  }
  t.fake.requests.length = 0;
}

/** `show ID body`, a new text in that file, and the `body=` argument that sends it. */
async function body(t: Rig, text: string): Promise<string> {
  const shown = await t.run("show", "ACME-14", "body");
  const file = /^full text: (.+)$/m.exec(shown.out)?.[1] as string;
  writeFileSync(file, text);
  return `body=${file}`;
}

const NEVER_LATE: [string, string[]][] = [
  ["state=", ["state=inReview"]],
  ["+label", ["+web"]],
  ["-label", ["-work-package"]],
  ["state= and a section", ["state=inReview", "section=plan.md"]],
  ["a label and a blocker", ["+web", "blocked-by=ACME-3"]],
  ["state= and assignee=", ["state=inReview", "assignee=me"]],
];

describe("a status or label change that cannot be made now", SLOW, () => {
  it("is never made later: the status a person set in the meantime stays", async () => {
    const t = rigged();
    await warm(t);
    const run = await t.away("set", "ACME-14", "state=inReview");
    t.issue(14).stateId = DONE;
    // Any command that reaches Linear sends what waits.
    await t.run("show", "ACME-13", "Plan");
    expect(t.issue(14).stateId).toBe(DONE);
    expect(run.out).toMatch(NOTHING);
    expect(run.code).toBe(1);
  });

  it.each(NEVER_LATE)("with %s and Linear away keeps nothing at all", async (_, args) => {
    const t = rigged();
    await warm(t);
    await t.away("comment", "ACME-13", "note.md");
    const before = queue(t);
    const run = await t.away("set", "ACME-14", ...args);
    expect(run.out).toMatch(NOTHING);
    expect(run.code).toBe(1);
    expect(queue(t)).toEqual(before);
    expect(before).toHaveLength(1);
  });

  it.each(NEVER_LATE)("with %s does not pass older changes that wait", async (_, args) => {
    const t = rigged();
    await warm(t);
    await t.away("comment", "ACME-13", "note.md");
    t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 2 });
    const run = await t.run("set", "ACME-14", ...args);
    expect(run.out).toBe(OLDER);
    expect(updates(t)).toEqual([]);
    expect(asked(t, "WriteRelationCreate")).toEqual([]);
    // The comment waits still, and nothing joined it.
    expect(queue(t)).toHaveLength(1);
  });

  it("is one live look and one update", async () => {
    const t = rigged();
    texts(t);
    expect((await t.run("set", "ACME-14", "state=done", "section=plan.md")).code).toBe(0);
    expect(asked(t, "WriteReadIssue")).toHaveLength(1);
    expect(updates(t)).toEqual([{ stateId: DONE, description: "## Plan\nSteps\n" }]);
  });

  it("sends no blocker when the update before it fails", async () => {
    const t = rigged();
    await warm(t);
    t.fake.fail({ operation: UPDATE, kind: "graphql_error" });
    const run = await t.run("set", "ACME-14", "+web", "blocked-by=ACME-3");
    expect(run.code).toBe(1);
    expect(asked(t, "WriteRelationCreate")).toEqual([]);
    expect(queue(t)).toEqual([]);
  });

  it.each([
    ["a comment", ["comment", "ACME-14", "note.md"]],
    ["a blocker alone", ["set", "ACME-14", "blocked-by=ACME-3"]],
    ["a new issue", ["new", "Made-up thing", "--type", "task"]],
  ])("is not so for %s, which waits as before", async (_, args) => {
    const t = rigged();
    await warm(t);
    await t.run("new", "Warm up", "--type", "task");
    expect((await t.away(...args)).out).toContain("queued");
    expect(queue(t)).toHaveLength(1);
  });
});

describe("a status change whose answer was lost", SLOW, () => {
  it("is OK when one look shows it, and is not sent again", async () => {
    const t = rigged();
    t.fake.fail({ operation: UPDATE, kind: "drop_after" });
    const run = await t.run("set", "ACME-14", "state=done", "+web", "assignee=me");
    expect(run.out).toBe("OK ACME-14 state Done, +web, assignee me\n");
    expect(updates(t)).toHaveLength(1);
    expect(asked(t, LOOK)).toHaveLength(1);
    expect(t.issue(14)).toMatchObject({ stateId: DONE, assigneeId: ADA });
    expect(queue(t)).toEqual([]);
  });

  it("says that it did not arrive when the look does not show it", async () => {
    const t = rigged();
    t.fake.fail({ operation: UPDATE, kind: "http_500" });
    const run = await t.run("set", "ACME-14", "state=done");
    expect(run.out).toBe(NOT_ARRIVED);
    expect(run.code).toBe(1);
    expect(updates(t)).toHaveLength(1);
    expect(asked(t, LOOK)).toHaveLength(1);
    expect(t.issue(14).stateId).toBe(TODO);
    expect(queue(t)).toEqual([]);
  });

  it("says that it is not known when the look fails too, and is not sent again", async () => {
    const t = rigged();
    t.fake.before(UPDATE, () => t.fake.fail({ operation: LOOK, kind: "http_500" }));
    t.fake.fail({ operation: UPDATE, kind: "drop_after" });
    const run = await t.run("set", "ACME-14", "state=done");
    expect(run.out).toBe(NOT_KNOWN);
    expect(updates(t)).toHaveLength(1);
    expect(queue(t)).toEqual([]);
  });

  it.each([
    ["the answer was lost", "drop_after"],
    ["Linear answered in part", "partial"],
  ] as const)(
    "says that it is not known when the text is there, the status is not, and %s",
    async (_, kind) => {
      const t = rigged();
      const send = await body(t, "Mine\n");
      t.fake.before(LOOK, () => {
        t.issue(14).stateId = TODO;
      });
      t.fake.fail({ operation: UPDATE, kind });
      const run = await t.run("set", "ACME-14", "state=done", send);
      expect(run.out).toBe(NOT_KNOWN);
      expect(t.issue(14).description).toBe("Mine\n");
    },
  );
});

// "Too many requests" names a wait. The look before the change is old by the end of it.
describe("a status or label change that Linear asks to send later", SLOW, () => {
  const TOO_MANY = /^FAILED Linear says there were too many requests; nothing was changed/;

  it.each([
    ["state=", ["state=inReview"], 1],
    ["state= from=", ["state=inReview", "from=todo"], 1],
    ["+label", ["+web"], 1],
    ["state= and a label", ["+web", "state=inReview"], 1],
    ["state=, with a wait of 0 seconds", ["state=inReview"], 0],
  ])("is not sent a second time: %s", async (_, args, retryAfterSec) => {
    const t = rigged();
    // A person moves the issue while the command would be waiting.
    t.fake.before(UPDATE, () => {
      t.issue(14).stateId = DONE;
    });
    t.fake.fail({ operation: UPDATE, kind: "rate_limit", retryAfterSec });
    const run = await t.run("set", "ACME-14", ...args);
    expect(run.out).toMatch(TOO_MANY);
    expect(run.code).toBe(1);
    expect(updates(t)).toHaveLength(1);
    expect(t.issue(14).stateId).toBe(DONE);
    expect(has(t, "web")).toBe(false);
    expect(queue(t)).toEqual([]);
  });

  it("does not reach an issue that is deleted during the wait", async () => {
    const t = rigged();
    t.fake.before(UPDATE, () => void trash(t));
    t.fake.fail({ operation: UPDATE, kind: "rate_limit", retryAfterSec: 1 });
    const run = await t.run("set", "ACME-14", "+web");
    expect(run.out).toMatch(TOO_MANY);
    expect(updates(t)).toHaveLength(1);
    expect(has(t, "web")).toBe(false);
  });

  it("still waits and asks again for the look before it, which changes nothing", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WriteReadIssue", kind: "rate_limit", retryAfterSec: 1 });
    const run = await t.run("set", "ACME-14", "state=done");
    expect(run.out).toBe("OK ACME-14 state Done\n");
    expect(asked(t, "WriteReadIssue")).toHaveLength(2);
  });
});

/** ACME-14 as a deleted issue is: in the trash, and archived with it. */
const trash = (t: Rig) =>
  Object.assign(t.issue(14), { trashed: true, archivedAt: "2026-01-06T09:00:00.000Z" });
const DELETED = "ACME-14 is deleted in Linear";
const SENDS = [
  UPDATE,
  "WriteCommentCreate",
  "WriteRelationCreate",
  "WorkDocumentCreate",
  "WorkDocumentUpdate",
];
const sent = (t: Rig) => t.fake.requests.map((r) => r.operation).filter((o) => SENDS.includes(o));

function notes(t: Rig): void {
  t.world.documents.push({
    id: uid(10, 1),
    title: "Notes",
    content: "Old text\n",
    projectId: null,
    issueId: uid(8, 14),
    creatorId: uid(2, 1),
    createdAt: "2026-01-05T09:00:00.000Z",
    updatedAt: "2026-01-05T09:00:00.000Z",
    archivedAt: null,
  });
}

/** Each change that a command makes to an issue. `send` gives the arguments. */
const CHANGES: [string, (t: Rig) => Promise<string[]> | string[]][] = [
  ["set state=", () => ["set", "ACME-14", "state=done"]],
  ["set +label", () => ["set", "ACME-14", "+web"]],
  ["set -label", () => ["set", "ACME-14", "-work-package"]],
  ["set assignee=", () => ["set", "ACME-14", "assignee=me"]],
  ["set blocked-by=", () => ["set", "ACME-14", "blocked-by=ACME-3"]],
  ["set section=", () => ["set", "ACME-14", "section=plan.md"]],
  ["set body=", async (t) => ["set", "ACME-14", await body(t, "New text\n")]],
  ["set state= from=", () => ["set", "ACME-14", "state=done", "from=todo"]],
  ["comment", () => ["comment", "ACME-14", "note.md"]],
  ["doc put of a new document", () => ["doc", "put", "ACME-14", "Fresh", "note.md"]],
  [
    "doc put of a document",
    async (t) => {
      expect((await t.run("doc", "get", "ACME-14", "Notes", "got.md")).code).toBe(0);
      writeFileSync(join(t.cwd, "got.md"), "Mine\n");
      return ["doc", "put", "ACME-14", "Notes", "got.md"];
    },
  ],
];

describe("an issue that is deleted", SLOW, () => {
  // The positive control: each of these changes something on an issue that is not deleted.
  it.each(CHANGES)("is not so: %s is sent", async (_, change) => {
    const t = rigged();
    texts(t);
    notes(t);
    const run = await t.run(...(await change(t)));
    expect(run.code, `${run.out}${run.err}`).toBe(0);
    expect(sent(t)).toHaveLength(1);
  });

  it.each(CHANGES)("refuses %s and sends nothing", async (_, change) => {
    const t = rigged();
    texts(t);
    notes(t);
    const args = await change(t);
    trash(t);
    const run = await t.run(...args);
    expect(run.out).toBe(`REFUSED ${DELETED}\n`);
    expect(run.code).toBe(1);
    expect(sent(t)).toEqual([]);
    expect(queue(t)).toEqual([]);
    expect(rejected(t)).toEqual([]);
  });

  // Older changes wait, so a new one would join them unsent: the command's own look refuses it.
  it.each(CHANGES.filter(([name]) => /section=|body=|doc put/.test(name)))(
    "refuses %s at once, and does not put it behind older changes",
    async (_, change) => {
      const t = rigged();
      texts(t);
      notes(t);
      const args = await change(t);
      t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 4 });
      expect((await t.run("comment", "ACME-13", "note.md")).out).toContain("queued");
      trash(t);
      const run = await t.run(...args);
      expect(run.out).toBe(`REFUSED ${DELETED}\n`);
      expect(queue(t)).toHaveLength(1);
    },
  );

  it("still gives its document to doc get", async () => {
    const t = rigged();
    notes(t);
    trash(t);
    const run = await t.run("doc", "get", "ACME-14", "Notes", "got.md");
    expect(run.out).toBe('OK "Notes" saved to got.md (9 characters)\n');
  });

  /** A first send that never reaches Linear, so that the change waits. */
  async function waiting(t: Rig, operation: string, args: string[]): Promise<void> {
    t.fake.fail({ operation, kind: "http_500", times: 2 });
    const run = await t.run(...args);
    expect(run.out, run.err).toContain("queued");
    t.fake.requests.length = 0;
  }
  const change = (name: string) =>
    CHANGES.find(([n]) => n === name)?.[1] as (typeof CHANGES)[number][1];
  const WAITING: [string, string][] = [
    ["comment", "WriteCommentCreate"],
    ["set blocked-by=", "WriteRelationCreate"],
    ["set section=", UPDATE],
    ["set body=", UPDATE],
    ["doc put of a new document", "WorkDocumentCreate"],
    ["doc put of a document", "WorkDocumentUpdate"],
  ];

  it.each(WAITING)("gets no %s that waited", async (name, operation) => {
    const t = rigged();
    texts(t);
    notes(t);
    await waiting(t, operation, await change(name)(t));
    trash(t);
    const flush = await t.run("show", "ACME-13", "Plan");
    expect(flush.err).toContain('not sent, kept in "rejected": ');
    expect(rejected(t).map((r) => r.why)).toEqual([DELETED]);
    expect(queue(t)).toEqual([]);
    expect(sent(t)).toEqual([]);
  });

  it.each(WAITING)("takes a %s that was posted before as sent", async (name, operation) => {
    const t = rigged();
    texts(t);
    notes(t);
    const args = await change(name)(t);
    // It arrives, the answer is lost, and the look before the second send fails.
    const look = {
      WriteCommentCreate: "WriteFindComment",
      WriteRelationCreate: "WriteBlockers",
      [UPDATE]: "WriteReadIssue",
      WorkDocumentCreate: "WorkFindDocument",
      WorkDocumentUpdate: "WriteReadDocument",
    }[operation] as string;
    t.fake.before(operation, () => t.fake.fail({ operation: look, kind: "http_500" }));
    t.fake.fail({ operation, kind: "drop_after" });
    expect((await t.run(...args)).out).toContain("queued");
    trash(t);
    const flush = await t.run("show", "ACME-13", "Plan");
    expect(flush.err).toContain("sent 1 waiting change\n");
    expect(rejected(t)).toEqual([]);
    expect(queue(t)).toEqual([]);
  });

  it("queues a comment while Linear is away, as before", async () => {
    const t = rigged();
    await warm(t);
    trash(t);
    expect((await t.away("comment", "ACME-14", "note.md")).out).toContain("queued");
    await t.run("show", "ACME-13", "Plan");
    expect(rejected(t).map((r) => r.why)).toEqual([DELETED]);
    expect(t.world.comments).toEqual([]);
  });
});

describe("set state= from=", SLOW, () => {
  const at = (t: Rig, stateId: string) => Object.assign(t.issue(14), { stateId });

  it.each([
    [["from=todo"], "from needs state="],
    [["state=done", "from=started"], "from started is unknown; allowed: backlog, todo"],
    [["state=done", "from=In Progress"], "from In Progress is unknown"],
    [["state=done", "from=todo,"], "from  is unknown"],
    [["state=done", "from=constructor"], "from constructor is unknown"],
    [["state=done", "from="], "from= needs a value"],
    [["state=done", "from=todo", "from=done"], "from is there twice"],
  ])("exits 2 for %j and asks Linear nothing", async (args, message) => {
    const t = rigged();
    const run = await t.run("set", "ACME-14", ...args);
    expect(run.code).toBe(2);
    expect(run.err).toContain(message);
    expect(t.fake.requests).toEqual([]);
  });

  it.each(["inProgress", "inReview"])(
    "changes the status when it is one of from: %s",
    async (w) => {
      const t = rigged();
      at(t, w === "inProgress" ? IN_PROGRESS : IN_REVIEW);
      const run = await t.run("set", "ACME-14", "state=done", "from=inReview,inProgress");
      expect(run.out).toBe("OK ACME-14 state Done\n");
      expect(updates(t)).toEqual([{ stateId: DONE }]);
    },
  );

  it.each([
    ["inProgress", "In Progress"],
    ["inReview,inProgress", "In Review or In Progress"],
    ["inReview,inProgress,todo", "In Review, In Progress or Todo"],
  ])("changes nothing at all when the status is none of %s", async (from, names) => {
    const t = rigged();
    texts(t);
    at(t, DONE);
    const run = await t.run(
      ...["set", "ACME-14", "state=backlog", `from=${from}`],
      ...["+web", "section=plan.md", "blocked-by=ACME-3", "assignee=me"],
    );
    expect(run.out).toBe(`REFUSED ACME-14 is Done, not ${names}; nothing was changed\n`);
    expect(run.code).toBe(1);
    expect(sent(t)).toEqual([]);
    expect(t.issue(14)).toMatchObject({ stateId: DONE, assigneeId: null, description: null });
  });

  it("compares the state by its id, not by the word or its spelling", async () => {
    const t = rigged();
    const states = { ...ACME_CONFIG.linear.states, inProgress: "in progress" };
    const config = { ...ACME_CONFIG, linear: { ...ACME_CONFIG.linear, states } };
    writeFileSync(join(t.cwd, "devflow.config.json"), JSON.stringify(config));
    at(t, IN_PROGRESS);
    const run = await t.run("set", "ACME-14", "state=In Review", "from=inProgress");
    expect(run.out).toBe("OK ACME-14 state In Review\n");
    expect(t.issue(14).stateId).toBe(IN_REVIEW);
  });

  it.each([[["from=inProgress"]], [["from=inReview"]]])(
    "says already, and sends nothing, when the issue is there (%j)",
    async (from) => {
      const t = rigged();
      at(t, IN_REVIEW);
      const run = await t.run("set", "ACME-14", "state=inReview", ...from);
      expect(run).toEqual({ code: 0, out: "OK ACME-14 already In Review\n", err: "" });
      expect(sent(t)).toEqual([]);
    },
  );

  it("sends the state again without from=, as before", async () => {
    const t = rigged();
    at(t, IN_REVIEW);
    expect((await t.run("set", "ACME-14", "state=inReview")).out).toBe(
      "OK ACME-14 state In Review\n",
    );
    expect(updates(t)).toEqual([{ stateId: IN_REVIEW }]);
  });

  it("still makes the other parts when the status is there already", async () => {
    const t = rigged();
    texts(t);
    at(t, IN_REVIEW);
    const run = await t.run(
      ...["set", "ACME-14", "state=inReview", "from=inProgress"],
      ...["+web", "assignee=me", "section=plan.md", "blocked-by=ACME-3"],
    );
    expect(run.out).toBe(
      "OK ACME-14 already In Review, +web, assignee me, section added, blocked by ACME-3\n",
    );
    expect(updates(t)).toEqual([
      {
        addedLabelIds: [labelId(t.world, "web")],
        assigneeId: ADA,
        description: "## Plan\nSteps\n",
      },
    ]);
    expect(has(t, "web")).toBe(true);
    expect(asked(t, "WriteRelationCreate")).toHaveLength(1);
  });

  it("sets a blocker when the status is there already, with no update", async () => {
    const t = rigged();
    at(t, IN_REVIEW);
    const run = await t.run(
      ...["set", "ACME-14", "state=inReview", "from=todo", "blocked-by=ACME-3"],
    );
    expect(run.out).toBe("OK ACME-14 already In Review, blocked by ACME-3\n");
    expect(sent(t)).toEqual(["WriteRelationCreate"]);
  });

  it("reads the ids afresh before it refuses, so that a replaced state of from= is found", async () => {
    const t = rigged();
    await warm(t);
    // "In Progress" is replaced in Linear by a state of the same name.
    const replaced = uid(3, 90);
    const old = t.world.states.find((s) => s.id === IN_PROGRESS);
    Object.assign(old as object, { id: replaced });
    at(t, replaced);
    const args = ["set", "ACME-14", "state=inReview", "from=inProgress"];
    expect((await t.run(...args)).out).toBe("OK ACME-14 state In Review\n");
  });

  it("reads the target state afresh too: an issue in the replaced one is there already", async () => {
    const t = rigged();
    await warm(t);
    const replaced = uid(3, 90);
    const old = t.world.states.find((s) => s.id === IN_REVIEW);
    Object.assign(old as object, { id: replaced });
    at(t, replaced);
    const run = await t.run("set", "ACME-14", "state=inReview", "from=inProgress");
    expect(run.out).toBe("OK ACME-14 already In Review\n");
    expect(updates(t)).toEqual([]);
  });

  // "In Review" is replaced, so the states are read again; a person acts just before that answer.
  it.each([
    ["moves the issue to Todo", { stateId: uid(3, 2) }, "is Todo, not In Progress or In Review"],
    ["takes the issue", { assigneeId: uid(2, 3) }, "is assigned to grace"],
    ["deletes the issue", { trashed: true }, "is deleted in Linear"],
    [
      "archives the issue",
      { archivedAt: "2026-01-06T09:00:00.000Z" },
      "is archived in Linear; restore it there first",
    ],
  ])(
    "looks at the issue again after that, and refuses when a person %s",
    async (_, theirs, why) => {
      const t = rigged();
      await warm(t);
      const replaced = uid(3, 90);
      const old = t.world.states.find((s) => s.id === IN_REVIEW);
      Object.assign(old as object, { id: replaced });
      at(t, replaced);
      t.fake.before("IdsStates", () => void Object.assign(t.issue(14), theirs));
      const run = await t.run(
        ...["set", "ACME-14", "state=done", "from=inProgress,inReview", "holder=me"],
      );
      expect(run.out).toContain(`REFUSED ACME-14 ${why}`);
      expect(updates(t)).toEqual([]);
      expect(t.issue(14)).toMatchObject(theirs);
    },
  );

  it.each([["state=done"], ["+web"]])(
    "changes %s on someone else's issue when the assignee is not asked for",
    async (change) => {
      const t = rigged();
      expect(t.issue(12).assigneeId).toBe(GRACE);
      const run = await t.run("set", "ACME-12", change);
      expect(run.code, run.out).toBe(0);
      expect(updates(t)).toHaveLength(1);
      expect(t.issue(12).assigneeId).toBe(GRACE);
    },
  );

  it("refuses someone else's issue before it looks at the status", async () => {
    const t = rigged();
    Object.assign(t.issue(14), { assigneeId: GRACE, stateId: DONE });
    const run = await t.run("set", "ACME-14", "state=inReview", "from=todo", "assignee=me");
    expect(run.out).toBe("REFUSED ACME-14 is assigned to grace\n");
  });

  it("keeps nothing when Linear is away", async () => {
    const t = rigged();
    await warm(t);
    const run = await t.away("set", "ACME-14", "state=inReview", "from=todo");
    expect(run.out).toMatch(NOTHING);
    expect(queue(t)).toEqual([]);
  });
});

// The same rule for a text that replaces one: no second send without a new look at the old text.
describe("a text change that Linear asks to send later", SLOW, () => {
  const TOO_MANY = /^FAILED Linear says there were too many requests; nothing was changed/;
  const THEIRS = "A person wrote this";
  const description = (t: Rig) => t.issue(14).description;
  const content = (t: Rig) => t.world.documents[0]?.content;
  const writeDescription = (t: Rig) => void Object.assign(t.issue(14), { description: THEIRS });
  const writeContent = (t: Rig) => {
    Object.assign(t.world.documents[0] ?? {}, { content: THEIRS });
  };
  type Text = [string, string, (t: Rig) => void, (t: Rig) => unknown];
  const TEXTS: Text[] = [
    ["set body=", UPDATE, writeDescription, description],
    ["set section=", UPDATE, writeDescription, description],
    ["doc put of a document", "WorkDocumentUpdate", writeContent, content],
  ];
  const command = (name: string) =>
    CHANGES.find(([n]) => n === name)?.[1] as (typeof CHANGES)[number][1];

  /** A person writes while the command would be waiting. */
  function busy(t: Rig, operation: string, person: (t: Rig) => void): void {
    t.fake.before(operation, () => person(t));
    t.fake.fail({ operation, kind: "rate_limit", retryAfterSec: 1 });
  }

  it.each(TEXTS)("is not sent a second time: %s", async (name, operation, person, live) => {
    const t = rigged();
    texts(t);
    notes(t);
    const args = await command(name)(t);
    busy(t, operation, person);
    const run = await t.run(...args);
    expect(run.out).toMatch(TOO_MANY);
    expect(run.code).toBe(1);
    expect(asked(t, operation)).toHaveLength(1);
    expect(live(t)).toBe(THEIRS);
    expect(queue(t)).toEqual([]);
  });

  it.each(TEXTS)("from the queue is compared again: %s", async (name, operation, person, live) => {
    const t = rigged();
    texts(t);
    notes(t);
    const args = await command(name)(t);
    t.fake.fail({ operation, kind: "http_500", times: 2 });
    expect((await t.run(...args)).out).toContain("queued");
    t.fake.requests.length = 0;
    busy(t, operation, person);
    const flush = await t.run("show", "ACME-13", "Plan");
    expect(flush.err).toContain("1 waiting change still waiting behind ");
    expect(asked(t, operation)).toHaveLength(1);
    expect(live(t)).toBe(THEIRS);
    expect(queue(t)).toHaveLength(1);
    await t.run("show", "ACME-13", "Plan");
    expect(rejected(t).map((r) => r.why)).toEqual([expect.stringContaining("changed in Linear")]);
    expect(asked(t, operation)).toHaveLength(1);
    expect(live(t)).toBe(THEIRS);
  });

  it("does not reach an issue that is deleted during the wait", async () => {
    const t = rigged();
    texts(t);
    busy(t, UPDATE, (rig) => void trash(rig));
    const run = await t.run("set", "ACME-14", "section=plan.md");
    expect(run.out).toMatch(TOO_MANY);
    expect(asked(t, UPDATE)).toHaveLength(1);
    expect(description(t)).toBeNull();
  });

  const READS: [string, string, (t: Rig) => void, (t: Rig) => unknown][] = [
    ["set body=", "WriteReadIssue", writeDescription, description],
    ["doc put of a document", "WriteReadDocument", writeContent, content],
  ];

  it.each(READS)(
    "is refused when a person writes during a wait on the look before it: %s",
    async (name, look, person, live) => {
      const t = rigged();
      texts(t);
      notes(t);
      const args = await command(name)(t);
      // For body= the first look is the command's own, so the person writes at the second.
      if (look === "WriteReadIssue") t.fake.before(look, () => busy(t, look, person));
      else busy(t, look, person);
      const run = await t.run(...args);
      expect(run.out).toMatch(/^REFUSED .*changed in Linear/);
      expect(live(t)).toBe(THEIRS);
      expect(sent(t)).toEqual([]);
    },
  );

  it("creates a document right after the look at its issue", async () => {
    const t = rigged();
    texts(t);
    const args = await command("doc put of a new document")(t);
    expect((await t.run(...args)).code).toBe(0);
    const order = t.fake.requests.map((r) => r.operation);
    expect(order[order.indexOf("WorkDocumentCreate") - 1]).toBe("WriteReadIssue");
  });

  it("replaces a document right after one look at its text and its issue", async () => {
    const t = rigged();
    notes(t);
    const args = await command("doc put of a document")(t);
    t.fake.requests.length = 0;
    expect((await t.run(...args)).code).toBe(0);
    const order = t.fake.requests.map((r) => r.operation);
    expect(order[order.indexOf("WorkDocumentUpdate") - 1]).toBe("WriteReadDocument");
  });
});
