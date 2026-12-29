// Linear answers a change with `success: true` and no record. The change is made, so devflow says
// so and never sends it again. Every change below really happens in the fake's world.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { asked, intercept, labelId, list, queue, withRig } from "../work/helpers.ts";
import { ADA, type Rig } from "./helpers.ts";

const rigged = withRig();

const MUTATIONS = [
  "WriteIssueCreate",
  "WriteIssueUpdate",
  "WriteCommentCreate",
  "WriteRelationCreate",
  "WorkProjectCreate",
  "WorkDocumentCreate",
  "WorkDocumentUpdate",
  "WorkProjectUpdateCreate",
  "WorkMilestoneCreate",
  "ClaimIssue",
];
/** How the look by id after a create goes; without one, the fake answers it. */
type Look = "fails" | "finds nothing";

/** Each change goes to the fake and is made; its record is then taken out of the answer. */
function withoutRecord(look?: Look): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
    if (operationName === "WriteFindIssue" && look === "fails") {
      return Response.json({ errors: [{ message: "made-up failure" }] });
    }
    if (operationName === "WriteFindIssue" && look === "finds nothing") {
      return Response.json({ data: { issues: { nodes: [] } } });
    }
    const response = await real(input, init);
    if (!MUTATIONS.includes(operationName)) return response;
    const body = (await response.json()) as { data: Record<string, Record<string, unknown>> };
    for (const payload of Object.values(body.data)) {
      for (const key of Object.keys(payload)) {
        if (key !== "success" && key !== "lastSyncId") payload[key] = null;
      }
    }
    return Response.json(body);
  });
}

const NEW = ["new", "Add a login page", "--type", "task"];
const made = (t: Rig) => t.world.issues.filter((i) => i.title === "Add a login page");
const blockers = (t: Rig, issueId: string) =>
  t.world.relations.filter((r) => r.relatedIssueId === issueId).map((r) => r.issueId);

/** One change reached the server and nothing waits. */
function once(t: Rig, operation: string): void {
  expect(asked(t, operation)).toHaveLength(1);
  expect(queue(t)).toEqual([]);
}

/** Runs `show ID body` and returns the file it names. */
async function shown(t: Rig, id: string): Promise<string> {
  const run = await t.run("show", id, "body");
  return /^full text: (.+)$/m.exec(run.out)?.[1] as string;
}
const recorded = (t: Rig, file: string) =>
  t.state<{ files?: Record<string, { hash: string }> }>("fetched").files?.[file]?.hash;

describe("new, answered without the issue", () => {
  it("answers OK with the identifier and creates one issue", async () => {
    const t = rigged();
    withoutRecord();
    const run = await t.run(...NEW);
    expect(run).toEqual({ code: 0, out: 'OK ACME-21 created "Add a login page"\n', err: "" });
    expect(made(t)).toHaveLength(1);
    once(t, "WriteIssueCreate");
  });

  it.each<Look>(["fails", "finds nothing"])(
    "answers OK with an id that show accepts when the look by id %s",
    async (look) => {
      const t = rigged();
      withoutRecord(look);
      const run = await t.run(...NEW);
      const id = made(t)[0]?.id as string;
      expect(run).toEqual({ code: 0, out: `OK ${id} created "Add a login page"\n`, err: "" });
      once(t, "WriteIssueCreate");
      vi.restoreAllMocks();
      expect((await list(t, "show", id)).out).toContain("Add a login page");
    },
  );

  it.each<Look | undefined>([undefined, "fails"])(
    "still sets the blockers (look: %s)",
    async (look) => {
      const t = rigged();
      withoutRecord(look);
      const run = await t.run(...NEW, "--blocked-by", "ACME-12", "--blocked-by", "ACME-14");
      expect([run.code, run.err]).toEqual([0, ""]);
      expect(run.out).toMatch(/^OK \S+ created "Add a login page"\n$/);
      expect(blockers(t, made(t)[0]?.id as string)).toEqual([t.issue(12).id, t.issue(14).id]);
      expect(asked(t, "WriteIssueCreate")).toHaveLength(1);
      expect(asked(t, "WriteRelationCreate")).toHaveLength(2);
      expect(queue(t)).toEqual([]);
    },
  );
});

describe("a queued create that is answered without the issue", () => {
  it("is done, leaves the queue and is not sent again", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WriteIssueCreate", kind: "http_500", times: 2 });
    expect((await t.run(...NEW)).out).toMatch(/ queued: /);
    expect(made(t)).toEqual([]);
    withoutRecord();
    const flush = await list(t, "show", "ACME-14");
    expect(flush.err).toContain("is now ACME-21\nsent 1 waiting change\n");
    expect(queue(t)).toEqual([]);
    await list(t, "show", "ACME-14");
    // Twice refused by the fault, once made.
    expect(asked(t, "WriteIssueCreate")).toHaveLength(3);
    expect(made(t)).toHaveLength(1);
  });
});

describe("set, answered without the issue", () => {
  it("replaces the description and records nothing for the file", async () => {
    const t = rigged();
    const file = await shown(t, "ACME-14");
    const before = recorded(t, file);
    expect(before).toBeDefined();
    writeFileSync(file, "New text\n");
    withoutRecord();
    const run = await t.run("set", "ACME-14", `body=${file}`);
    expect(run).toEqual({ code: 0, out: "OK ACME-14 description replaced\n", err: "" });
    expect(t.issue(14).description).toBe("New text\n");
    expect(recorded(t, file)).toBe(before);
    once(t, "WriteIssueUpdate");
  });

  it("adds a section", async () => {
    const t = rigged();
    t.file("plan.md", "## Plan\nOne step.\n");
    withoutRecord();
    const run = await t.run("set", "ACME-14", "section=plan.md");
    expect(run).toEqual({ code: 0, out: "OK ACME-14 section added\n", err: "" });
    expect(t.issue(14).description).toContain("One step.");
    once(t, "WriteIssueUpdate");
  });

  it.each([
    ["state=inProgress", "state In Progress"],
    ["+web", "+web"],
    ["assignee=me", "assignee me"],
  ])("changes %s and names the issue", async (arg, said) => {
    const t = rigged();
    withoutRecord();
    const run = await t.run("set", "ACME-14", arg);
    expect(run).toEqual({ code: 0, out: `OK ACME-14 ${said}\n`, err: "" });
    once(t, "WriteIssueUpdate");
  });

  it("changes a status and a text from a file together, and records nothing for it", async () => {
    const t = rigged();
    const file = await shown(t, "ACME-14");
    const before = recorded(t, file);
    writeFileSync(file, "New text\n");
    withoutRecord();
    const run = await t.run("set", "ACME-14", "assignee=me", `body=${file}`);
    expect(run).toEqual({
      code: 0,
      out: "OK ACME-14 assignee me, description replaced\n",
      err: "",
    });
    expect(t.issue(14)).toMatchObject({ assigneeId: ADA, description: "New text\n" });
    expect(recorded(t, file)).toBe(before);
    once(t, "WriteIssueUpdate");
  });

  it("sets a blocker", async () => {
    const t = rigged();
    withoutRecord();
    const run = await t.run("set", "ACME-14", "blocked-by=ACME-12");
    expect(run).toEqual({ code: 0, out: "OK ACME-14 blocked by ACME-12\n", err: "" });
    expect(blockers(t, t.issue(14).id)).toContain(t.issue(12).id);
    once(t, "WriteRelationCreate");
  });

  it("sets a status and a blocker", async () => {
    const t = rigged();
    withoutRecord();
    const run = await t.run("set", "ACME-14", "state=inProgress", "blocked-by=ACME-12");
    expect(run).toEqual({
      code: 0,
      out: "OK ACME-14 state In Progress, blocked by ACME-12\n",
      err: "",
    });
    once(t, "WriteIssueUpdate");
    once(t, "WriteRelationCreate");
  });
});

describe("other changes, answered without the record", () => {
  it.each([
    [
      ["project", "create", "Reef"],
      'OK "Reef" created, not started; "linear next" looks at it only after "linear project start"',
      "WorkProjectCreate",
    ],
    [
      ["project", "update", "Harbor", "a.md"],
      'OK "Harbor" status update posted',
      "WorkProjectUpdateCreate",
    ],
    [
      ["project", "milestone", "Harbor", "Beta"],
      'OK "Harbor" milestone "Beta" added',
      "WorkMilestoneCreate",
    ],
    [["comment", "ACME-14", "a.md"], "OK ACME-14 commented (6 characters)", "WriteCommentCreate"],
  ])("answers %j as usual", async (args, out, operation) => {
    const t = rigged();
    t.file("a.md", "Words\n");
    withoutRecord();
    const run = await t.run(...args);
    expect(run).toEqual({ code: 0, out: `${out}\n`, err: "" });
    once(t, operation);
  });

  it("stores a new document and a changed one, and records no text for the file", async () => {
    const t = rigged();
    withoutRecord();
    const put = ["doc", "put", "Harbor", "Notes"];
    const first = await t.run(...put, t.file("put.md", "One\n"));
    expect(first).toEqual({ code: 0, out: 'OK "Notes" created (4 characters)\n', err: "" });
    expect(recorded(t, join(t.cwd, "put.md"))).toBeUndefined();
    once(t, "WorkDocumentCreate");

    await t.run("doc", "get", "Harbor", "Notes", "got.md");
    const file = join(t.cwd, "got.md");
    const before = recorded(t, file);
    writeFileSync(file, "Two\n");
    const second = await t.run(...put, "got.md");
    expect(second).toEqual({ code: 0, out: 'OK "Notes" updated (4 characters)\n', err: "" });
    expect(recorded(t, file)).toBe(before);
    once(t, "WorkDocumentUpdate");
  });

  it("claims an issue, which never reads the record", async () => {
    const t = rigged();
    t.issue(14).labelIds = [labelId(t.world, "task")];
    withoutRecord();
    const run = await t.run("claim", "ACME-14", "--kind", "feat", "--area", "web");
    expect(run).toEqual({ code: 0, out: "OK ACME-14 claimed: In Progress, feat, web\n", err: "" });
    once(t, "ClaimIssue");
  });
});

describe("an answer without success", () => {
  it.each([
    [NEW, "WriteIssueCreate", "issueCreate"],
    [["set", "ACME-14", "state=inProgress"], "WriteIssueUpdate", "issueUpdate"],
  ])("is still a refusal for %j", async (args, operation, field) => {
    const t = rigged();
    intercept(operation, () =>
      Response.json({ data: { [field]: { success: false, issue: null } } }),
    );
    const run = await t.run(...args);
    expect(run.code).toBe(1);
    expect(run.out).toBe("FAILED Linear did not do it\n");
    expect(queue(t)).toEqual([]);
  });
});
