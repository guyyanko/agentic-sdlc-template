// An update that Linear answers with an error may have been done. It is looked up once, by what it
// was to change, and the answer says what is true. It is never sent again for that.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { uid, type World } from "../fake/index.ts";
import { asked, labelId, queue, rejected, withRig } from "../work/helpers.ts";
import { ADA, type Rig } from "./helpers.ts";

const rigged = withRig();
const SLOW = { timeout: 30_000 };
const REFUSED_BY_LINEAR = "FAILED Linear refused: The fake was told to refuse this\n";
const NOT_KNOWN_ISSUE =
  "FAILED it is not known whether the change to ACME-14 arrived; look with devflow linear show ACME-14\n";
const NOT_KNOWN_DOCUMENT =
  'FAILED it is not known whether "Notes" was stored; run "doc get" into a new file and look\n';

const ISSUE = "WriteIssueUpdate";
const DOCUMENT = "WorkDocumentUpdate";
const PROJECT = "WorkProjectUpdate";

const writes = (t: Rig) =>
  t.fake.requests.map((r) => r.operation).filter((o) => [ISSUE, DOCUMENT, PROJECT].includes(o));

function notes(t: Rig): World["documents"][number] {
  const made = {
    id: uid(10, 1),
    title: "Notes",
    content: "Old text\n",
    projectId: uid(6, 1),
    issueId: null,
    creatorId: uid(2, 1),
    createdAt: "2026-01-05T09:00:00.000Z",
    updatedAt: "2026-01-05T09:00:00.000Z",
    archivedAt: null,
  };
  t.world.documents.push(made);
  return made;
}
/** `doc get`, a new text in that file, and the `put` of it. */
async function fetched(t: Rig, text: string): Promise<string[]> {
  expect((await t.run("doc", "get", "Harbor", "Notes", "got.md")).code).toBe(0);
  writeFileSync(join(t.cwd, "got.md"), text);
  return ["doc", "put", "Harbor", "Notes", "got.md"];
}
async function body(t: Rig, text: string): Promise<string[]> {
  const shown = await t.run("show", "ACME-14", "body");
  const file = /^full text: (.+)$/m.exec(shown.out)?.[1] as string;
  writeFileSync(file, text);
  return ["set", "ACME-14", `body=${file}`];
}

type Change = {
  name: string;
  args(t: Rig): Promise<string[]> | string[];
  there(t: Rig): unknown;
  before: unknown;
  after: unknown;
  answer: string;
};
const has = (t: Rig, name: string) => t.issue(14).labelIds.includes(labelId(t.world, name));
const CHANGES: Change[] = [
  {
    name: "set state=",
    args: () => ["set", "ACME-14", "state=Done"],
    there: (t) => t.issue(14).stateId,
    before: uid(3, 2),
    after: uid(3, 5),
    answer: "OK ACME-14 state Done\n",
  },
  {
    name: "set +label",
    args: () => ["set", "ACME-14", "+web"],
    there: (t) => has(t, "web"),
    before: false,
    after: true,
    answer: "OK ACME-14 +web\n",
  },
  {
    name: "set -label",
    args: () => ["set", "ACME-14", "-work-package"],
    there: (t) => has(t, "work-package"),
    before: true,
    after: false,
    answer: "OK ACME-14 -work-package\n",
  },
  {
    name: "set body=",
    args: (t) => body(t, "New text\n"),
    there: (t) => t.issue(14).description,
    before: null,
    after: "New text\n",
    answer: "OK ACME-14 description replaced\n",
  },
  {
    name: "set assignee=",
    args: () => ["set", "ACME-14", "assignee=me"],
    there: (t) => t.issue(14).assigneeId,
    before: null,
    after: ADA,
    answer: "OK ACME-14 assignee me\n",
  },
];

describe("an update answered in part", SLOW, () => {
  it.each(CHANGES)("answers OK for $name and sends it once", async (change) => {
    const t = rigged();
    const args = await change.args(t);
    t.fake.fail({ operation: ISSUE, kind: "partial" });
    const run = await t.run(...args);
    expect(run.out).toBe(change.answer);
    expect(change.there(t)).toEqual(change.after);
    expect(writes(t)).toEqual([ISSUE]);
    expect(asked(t, "WriteLookIssue")).toHaveLength(1);
    expect(queue(t)).toEqual([]);
  });

  it.each(CHANGES)("keeps the refusal of $name when nothing is there", async (change) => {
    const t = rigged();
    const args = await change.args(t);
    t.fake.fail({ operation: ISSUE, kind: "graphql_error" });
    const run = await t.run(...args);
    expect(run.out).toBe(REFUSED_BY_LINEAR);
    expect(change.there(t)).toEqual(change.before);
    expect(writes(t)).toEqual([ISSUE]);
    expect(queue(t)).toEqual([]);
  });

  it("answers OK for state, labels and a section at once", async () => {
    const t = rigged();
    t.file("plan.md", "## Plan\nSteps");
    t.fake.fail({ operation: ISSUE, kind: "partial" });
    const run = await t.run("set", "ACME-14", "state=Done", "+web", "section=plan.md");
    expect(run.out).toBe("OK ACME-14 state Done, +web, section added\n");
    expect(writes(t)).toEqual([ISSUE]);
  });

  it("answers OK for a document, and a second put from the same file works", async () => {
    const t = rigged();
    const document = notes(t);
    const args = await fetched(t, "Mine\n");
    t.fake.fail({ operation: DOCUMENT, kind: "partial" });
    expect((await t.run(...args)).out).toBe('OK "Notes" updated (5 characters)\n');
    expect(writes(t)).toEqual([DOCUMENT]);
    writeFileSync(join(t.cwd, "got.md"), "Mine again\n");
    expect((await t.run(...args)).out).toBe('OK "Notes" updated (11 characters)\n');
    expect(document.content).toBe("Mine again\n");
  });

  it("records a description that arrived for the file it was sent from", async () => {
    const t = rigged();
    const args = await body(t, "Mine\n");
    t.fake.fail({ operation: ISSUE, kind: "partial" });
    expect((await t.run(...args)).code).toBe(0);
    writeFileSync((args[2] as string).slice("body=".length), "Mine again\n");
    expect((await t.run(...args)).out).toBe("OK ACME-14 description replaced\n");
    expect(t.issue(14).description).toBe("Mine again\n");
  });

  it("records a description that arrived with an assignee change", async () => {
    const t = rigged();
    const args = await body(t, "Mine\n");
    t.fake.fail({ operation: ISSUE, kind: "partial" });
    expect((await t.run(...args, "assignee=me")).code).toBe(0);
    writeFileSync((args[2] as string).slice("body=".length), "Mine again\n");
    expect((await t.run(...args)).out).toBe("OK ACME-14 description replaced\n");
  });

  it("keeps the refusal of a document that is unchanged", async () => {
    const t = rigged();
    const document = notes(t);
    const args = await fetched(t, "Mine\n");
    t.fake.fail({ operation: DOCUMENT, kind: "graphql_error" });
    expect((await t.run(...args)).out).toBe(REFUSED_BY_LINEAR);
    expect(document.content).toBe("Old text\n");
    expect(writes(t)).toEqual([DOCUMENT]);
  });

  it("answers OK for project complete, and keeps the refusal when it is not completed", async () => {
    const t = rigged();
    const args = ["project", "complete", "Lagoon"];
    const lagoon = () => t.world.projects.find((p) => p.name === "Lagoon")?.statusId;
    t.fake.fail({ operation: PROJECT, kind: "graphql_error" });
    expect((await t.run(...args)).out).toBe(REFUSED_BY_LINEAR);
    expect(lagoon()).toBe(uid(5, 2));
    t.fake.fail({ operation: PROJECT, kind: "partial" });
    expect((await t.run(...args)).out).toBe('OK "Lagoon" completed\n');
    expect(lagoon()).toBe(uid(5, 4));
    expect(writes(t)).toEqual([PROJECT, PROJECT]);
  });

  it("says it is not known for project complete when the look-up fails", async () => {
    const t = rigged();
    t.fake.before(PROJECT, () =>
      t.fake.fail({ operation: "WorkProjectStatusOf", kind: "http_500" }),
    );
    t.fake.fail({ operation: PROJECT, kind: "partial" });
    expect((await t.run("project", "complete", "Lagoon")).out).toBe(
      'FAILED it is not known whether "Lagoon" was completed; look at the project in Linear before you run the command again\n',
    );
    expect(writes(t)).toEqual([PROJECT]);
    expect(t.state("ids")).toEqual({});
  });
});

/** The fault `partial`, and then the look-up fails too. */
function lookFails(t: Rig, operation: string, look: string): void {
  t.fake.before(operation, () => t.fake.fail({ operation: look, kind: "http_500" }));
  t.fake.fail({ operation, kind: "partial" });
}

describe("an update of which nothing can be told", SLOW, () => {
  it.each([
    ["set +label", ["set", "ACME-14", "+web"]],
    ["set assignee=", ["set", "ACME-14", "assignee=me"]],
  ])("says so for %s when the look-up fails", async (_, args) => {
    const t = rigged();
    lookFails(t, ISSUE, "WriteLookIssue");
    expect((await t.run(...args)).out).toBe(NOT_KNOWN_ISSUE);
    expect(writes(t)).toEqual([ISSUE]);
    expect(queue(t)).toEqual([]);
  });

  it("forgets the remembered ids also then", async () => {
    const t = rigged();
    lookFails(t, ISSUE, "WriteLookIssue");
    expect((await t.run("set", "ACME-14", "+web")).out).toBe(NOT_KNOWN_ISSUE);
    expect(t.state("ids")).toEqual({});
  });

  it("forgets the remembered ids also when the change is there after all", async () => {
    const t = rigged();
    t.fake.fail({ operation: ISSUE, kind: "partial" });
    expect((await t.run("set", "ACME-14", "+web")).code).toBe(0);
    expect(t.state("ids")).toEqual({});
  });

  it.each([[[]], [["assignee=me"]]])(
    "says so for a description that somebody changed before the look-up (%j)",
    async (more) => {
      const t = rigged();
      const args = [...(await body(t, "Mine\n")), ...more];
      t.fake.before("WriteLookIssue", () => {
        t.issue(14).description = "Somebody else";
      });
      t.fake.fail({ operation: ISSUE, kind: "partial" });
      expect((await t.run(...args)).out).toBe(NOT_KNOWN_ISSUE);
      expect(writes(t)).toEqual([ISSUE]);
      expect(t.issue(14).description).toBe("Somebody else");
    },
  );

  it.each([
    ["the look-up fails", (t: Rig) => lookFails(t, DOCUMENT, "WorkReadDocument")],
    [
      "somebody changed it",
      (t: Rig) => {
        t.fake.before(DOCUMENT, () => {
          t.fake.before("WorkReadDocument", (w) => {
            (w.documents[0] as World["documents"][number]).content = "Somebody else\n";
          });
        });
        t.fake.fail({ operation: DOCUMENT, kind: "partial" });
      },
    ],
  ])("says so for a document when %s", async (_, arrange) => {
    const t = rigged();
    notes(t);
    const args = await fetched(t, "Mine\n");
    arrange(t);
    expect((await t.run(...args)).out).toBe(NOT_KNOWN_DOCUMENT);
    expect(writes(t)).toEqual([DOCUMENT]);
  });
});

describe("an update answered in part, in a flush", SLOW, () => {
  /** A section that waits behind a comment, never sent; then let the next command send both. */
  async function flushed(t: Rig, arrange: () => void) {
    t.file("note.md", "A made-up note");
    t.file("plan.md", "## Plan\nSteps");
    expect((await t.run("comment", "ACME-11", "note.md")).code).toBe(0);
    expect((await t.away("comment", "ACME-11", "note.md")).out).toContain("queued");
    t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 2 });
    expect((await t.run("set", "ACME-14", "section=plan.md")).out).toContain("queued");
    arrange();
    return t.run("show", "ACME-13", "Plan");
  }

  it("takes a change that is there as sent", async () => {
    const t = rigged();
    const run = await flushed(t, () => t.fake.fail({ operation: ISSUE, kind: "partial" }));
    expect(run.err).toContain("sent 2 waiting changes\n");
    expect(queue(t)).toEqual([]);
    expect(rejected(t)).toEqual([]);
    expect(t.issue(14).description).toBe("## Plan\nSteps");
  });

  it("moves one of which nothing can be told to rejected, with that reason", async () => {
    const t = rigged();
    await flushed(t, () => lookFails(t, ISSUE, "WriteLookIssue"));
    expect(queue(t)).toEqual([]);
    expect(rejected(t)).toMatchObject([{ why: NOT_KNOWN_ISSUE.slice("FAILED ".length, -1) }]);
  });

  it("keeps the refusal of one that is not there", async () => {
    const t = rigged();
    await flushed(t, () => t.fake.fail({ operation: ISSUE, kind: "graphql_error" }));
    expect(rejected(t)).toMatchObject([{ why: REFUSED_BY_LINEAR.slice("FAILED ".length, -1) }]);
  });
});
