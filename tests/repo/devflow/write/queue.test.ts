import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createState, textHash } from "../../../../scripts/devflow/core/state.ts";
import { LinearError } from "../../../../scripts/devflow/linear/client.ts";
import type { Entry, Rejected } from "../../../../scripts/devflow/linear/queue.ts";
import { deliver, sendWrite } from "../../../../scripts/devflow/linear/write.ts";
import { cleanup, uid } from "../fake/index.ts";
import { KEY, mode, type Rig, rig, until } from "./helpers.ts";

let t: Rig;
beforeEach(async () => {
  t = await rig();
  t.file("note.md", "A made-up note");
});
afterEach(async () => {
  await t.fake.close();
  cleanup();
});

const NEW = ["new", "Queued work", "--type", "task"];
/** A command that sends what waits and then does nothing of its own. */
const FLUSH = ["comment"];
/** One look at everything a test needs remembered, so that a command works with Linear away. */
const warm = async () => {
  expect((await t.run("set", "ACME-16", "state=backlog", "+task")).code).toBe(0);
  await t.run("new", "Warm up", "--type", "task");
  t.fake.requests.length = 0;
};
const queue = () => t.state<Entry[]>("queue");
const rejected = () => t.state<Rejected[]>("rejected");
const made = () => t.world.issues.filter((i) => i.title === "Queued work");
const QUEUED =
  "queued: Linear cannot be reached; the next devflow command that reaches it sends this";

describe("with Linear away", () => {
  it("keeps the writes, lets work go on by UUID, and sends all in order exactly once", async () => {
    await warm();
    const first = await t.away(...NEW, "--blocked-by", "ACME-3");
    const uuid = /^OK ([0-9a-f-]{36}) queued/.exec(first.out)?.[1] as string;
    expect(first.out).toBe(`OK ${uuid} ${QUEUED}\n`);
    expect((await t.away("set", uuid, "blocked-by=ACME-2")).out).toBe(`OK ${uuid} ${QUEUED}\n`);
    expect((await t.away("comment", uuid, "note.md")).out).toBe(`OK ${uuid} ${QUEUED}\n`);
    expect(queue().map((e) => [e.op, e.attempted])).toEqual([
      ["issueCreate", false],
      ["relationCreate", false],
      ["relationCreate", false],
      ["commentCreate", false],
    ]);
    expect(t.writes()).toEqual([]);

    const flush = await t.run(...FLUSH);
    expect(flush.err).toContain(`${uuid} is now ACME-22`);
    expect(flush.err).toContain("sent 4 waiting changes");
    expect(t.writes()).toEqual([
      "WriteIssueCreate",
      "WriteRelationCreate",
      "WriteRelationCreate",
      "WriteCommentCreate",
    ]);
    expect(queue()).toEqual([]);
    expect(made()).toMatchObject([{ id: uuid }]);
    expect(t.world.comments).toMatchObject([{ issueId: uuid }]);

    await t.run(...FLUSH);
    expect(t.writes()).toHaveLength(4);
  });

  it("keeps a new write behind the ones that still wait, and does not send it", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 2 });
    t.file("second.md", "Second");
    const run = await t.run("comment", "ACME-14", "second.md");
    expect(run.out).toBe(`OK ACME-14 ${QUEUED}\n`);
    expect(queue().map((e) => e.input.body)).toEqual(["A made-up note", "Second"]);
    await t.run(...FLUSH);
    expect(t.world.comments.map((c) => c.body)).toEqual(["A made-up note", "Second"]);
  });

  it("moves a refused entry to rejected with one line, and sends the rest", async () => {
    await warm();
    await t.away("comment", "ACME-99", "note.md");
    await t.away("comment", "ACME-14", "note.md");
    const flush = await t.run(...FLUSH);
    expect(flush.err).toContain(
      'not sent, kept in "rejected": comment (ACME-99): Linear refused: Entity not found: Issue\n',
    );
    expect(rejected()).toMatchObject([
      { op: "commentCreate", ref: "ACME-99", why: "Linear refused: Entity not found: Issue" },
    ]);
    expect(Date.parse(rejected()[0]?.at as string)).not.toBeNaN();
    expect(queue()).toEqual([]);
    expect(t.world.comments).toHaveLength(1);
  });

  it("forgets the remembered ids when a waiting write that used them is refused", async () => {
    await warm();
    await t.away(...NEW, "--area", "web");
    const web = t.world.labels.find((l) => l.name === "web");
    if (web) web.retired = true;
    await t.run(...FLUSH);
    expect(rejected()).toMatchObject([{ why: "Linear refused: the label is retired" }]);
    expect(t.state("ids")).toEqual({});
  });

  it("checks a waiting description against Linear and refuses a text changed there", async () => {
    await warm();
    t.file("plan.md", "## Plan\nSteps\n");
    t.fake.before("WriteIssueUpdate", () => {
      t.fake.fail({ operation: "WriteReadIssue", kind: "http_500" });
    });
    t.fake.fail({ operation: "WriteIssueUpdate", kind: "timeout_before" });
    expect((await t.run("set", "ACME-14", "section=plan.md")).out).toBe(`OK ACME-14 ${QUEUED}\n`);
    t.issue(14).description = "Changed by hand";
    const flush = await t.run(...FLUSH);
    expect(flush.err).toContain('the description changed in Linear; run "show ACME-14 body" again');
    expect(t.issue(14).description).toBe("Changed by hand");
    expect(rejected()).toHaveLength(1);
  });

  it("keeps an entry of another workspace and says so", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    t.world.workspace = { id: uid(0, 2), name: "Other", urlKey: "other" };
    const flush = await t.run(...FLUSH);
    expect(flush.err).toContain("1 waiting change for another workspace, left alone\n");
    expect(t.writes()).toEqual([]);
    expect(queue()).toHaveLength(1);
    // It does not hold up the writes of this workspace, once the key is the right one again.
    t.world.workspace = { id: uid(0, 1), name: "Acme", urlKey: "acme" };
    const [kept] = queue();
    writeFileSync(t.stateFile("queue"), JSON.stringify([{ ...kept, workspace: uid(0, 2) }]));
    const next = await t.run("comment", "ACME-13", "note.md");
    expect(next.out).toMatch(/^OK ACME-13 commented/);
    expect(next.err).toContain("1 waiting change for another workspace, left alone\n");
  });

  it("stops at a rate limit and keeps the rest for later", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    await t.away("comment", "ACME-13", "note.md");
    t.fake.fail({ operation: "WriteCommentCreate", kind: "rate_limit" });
    const flush = await t.run(...FLUSH);
    expect(flush.err).toContain(
      "2 waiting changes still waiting behind comment (ACME-14): Linear says there were too many",
    );
    expect(queue().map((e) => e.attempted)).toEqual([false, false]);
    await t.run(...FLUSH);
    expect(t.world.comments).toHaveLength(2);
  });

  it("sends nothing while the workspace cannot be read live", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    t.fake.fail({ operation: "IdsOrganization", kind: "http_500" });
    expect((await t.run(...FLUSH)).err).toContain("1 waiting change not sent: Linear failed");
    expect(t.writes()).toEqual([]);
    expect(queue()).toHaveLength(1);
  });

  it("stops at an entry it has to keep, so that a later one does not pass it", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    await t.away("comment", "ACME-13", "note.md");
    t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 2 });
    const flush = await t.run(...FLUSH);
    expect(flush.err).toContain(
      "2 waiting changes still waiting behind comment (ACME-14): Linear failed (HTTP 500)",
    );
    expect(t.writes()).toEqual(["WriteCommentCreate", "WriteCommentCreate"]);
    expect(queue().map((e) => e.attempted)).toEqual([true, false]);
  });

  it("works out the place of a new issue when it is sent, not when it was asked for", async () => {
    await warm();
    await t.away(...NEW);
    t.issue(14).sortOrder = 9000;
    await t.run(...FLUSH);
    expect(made()[0]?.sortOrder).toBe(9001);
  });

  it.each([
    ["section", [], "## Plan\nSteps", false],
    ["body", ["read"], "## Plan\nSteps", true],
  ])(
    "sends a waiting %s= and records it as read only for body=",
    async (field, _r, text, counts) => {
      await warm();
      let file = "plan.md";
      if (field === "body") {
        const shown = await t.run("show", "ACME-14", "body");
        file = /^full text: (.+)$/m.exec(shown.out)?.[1] as string;
      }
      writeFileSync(resolve(t.cwd, file), text);
      // Records are kept under the real path of a file.
      const real = realpathSync(resolve(t.cwd, file));
      const recorded = () =>
        t.state<{ files?: Record<string, { hash: string }> }>("fetched").files?.[real]?.hash;
      const before = recorded();
      t.fake.fail({ operation: "WriteIssueUpdate", kind: "http_500", times: 2 });
      expect((await t.run("set", "ACME-14", `${field}=${file}`)).out).toContain(QUEUED);
      // Only a text that replaces the description names the file it came from.
      const [waiting] = t.state<{ base: { file?: string } }[]>("queue");
      expect(waiting?.base.file).toBe(counts ? real : undefined);
      await t.run(...FLUSH);
      expect(t.issue(14).description).toBe(text);
      expect(recorded()).toBe(counts ? textHash(text) : before);
    },
  );

  it("names the entry that holds up the queue, and why", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    for (const round of [1, 2]) {
      t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 2 });
      t.file("next.md", `Next ${round}`);
      const run = await t.run("comment", "ACME-13", "next.md");
      expect(run.out).toBe(`OK ACME-13 ${QUEUED}\n`);
      const count = round === 1 ? "1 waiting change" : "2 waiting changes";
      expect(run.err).toBe(
        `${count} still waiting behind comment (ACME-14): Linear failed (HTTP 500); a change may have been made\n`,
      );
    }
  });

  it("keeps the last 100 refused entries", async () => {
    await warm();
    const old = Array.from({ length: 100 }, (_, i) => ({ entry: `old-${i}` }));
    createState(dirname(t.stateFile("queue"))).write("rejected", old);
    await t.away("comment", "ACME-99", "note.md");
    await t.run(...FLUSH);
    expect(rejected()).toHaveLength(100);
    expect(rejected()[0]?.entry).toBe("old-1");
    expect(rejected().at(-1)?.ref).toBe("ACME-99");
  });

  it("lets a command report its own error when the key is missing", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    delete (t.env as Partial<Record<string, string>>).DEVFLOW_LINEAR_KEY;
    const run = await t.run("comment", "ACME-14", "note.md");
    expect(run.out).toMatch(/^REFUSED /);
    expect(run.err).toContain("1 waiting change not sent: ");
    expect(queue()).toHaveLength(1);
  });
});

describe("an issue that would block itself", () => {
  it("is refused at once, also with Linear away, and nothing is kept", async () => {
    await warm();
    const run = await t.away("set", "ACME-14", "blocked-by=acme-14");
    expect(run.out).toBe("REFUSED an issue cannot block itself\n");
    expect(queue()).toEqual([]);
  });
});

describe("an answer that never comes", () => {
  it.each(["timeout_after", "drop_after", "timeout_before", "http_500"] as const)(
    "leaves exactly one issue, one comment, one blocker and one update after %s",
    async (kind) => {
      await warm();
      // Each fault is set just before the command that meets it: the rig shortens the time limit
      // for that one command only.
      const fail = (...operations: string[]) => {
        for (const operation of operations) t.fake.fail({ operation, kind });
      };
      fail("WriteIssueCreate", "WriteRelationCreate");
      const created = await t.run(...NEW, "--blocked-by", "ACME-3");
      expect(created.out).toBe('OK ACME-22 created "Queued work"\n');
      fail("WriteCommentCreate");
      expect((await t.run("comment", "ACME-22", "note.md")).out).toMatch(/commented/);
      fail("WriteIssueUpdate");
      t.file("plan.md", "## Plan\nSteps");
      const added = await t.run("set", "ACME-22", "section=plan.md");
      expect(added.out).toBe("OK ACME-22 section added\n");
      expect(made()).toHaveLength(1);
      expect(t.world.comments).toHaveLength(1);
      expect(t.world.relations).toHaveLength(2);
      expect(queue()).toEqual([]);
    },
    // Four time limits are waited out, one after the other.
    20_000,
  );

  it.each([
    ["WriteIssueCreate", "WriteFindIssue", NEW],
    ["WriteCommentCreate", "WriteFindComment", ["comment", "ACME-14", "note.md"]],
    ["WriteRelationCreate", "WriteBlockers", ["set", "ACME-14", "blocked-by=ACME-3"]],
  ])(
    "keeps %s when it cannot be looked up, and a later flush leaves one",
    async (op, look, args) => {
      await warm();
      const counts = () => [made().length, t.world.comments.length, t.world.relations.length];
      const before = counts().reduce((a, b) => a + b);
      // Armed only once the change is on its way, so that the look before it still works.
      t.fake.before(op, () => t.fake.fail({ operation: look, kind: "http_500" }));
      t.fake.fail({ operation: op, kind: "timeout_after" });
      expect((await t.run(...(args as string[]))).out).toContain(QUEUED);
      expect(queue()).toMatchObject([{ attempted: true }]);
      await t.run(...FLUSH);
      expect(queue()).toEqual([]);
      expect(counts().reduce((a, b) => a + b)).toBe(before + 1);
      expect(t.writes()).toEqual([op]);
    },
  );

  it("sends an update at most twice before it waits", async () => {
    await warm();
    t.fake.fail({ operation: "WriteIssueUpdate", kind: "http_500", times: 5 });
    t.file("plan.md", "## Plan\nSteps");
    expect((await t.run("set", "ACME-14", "section=plan.md")).out).toBe(`OK ACME-14 ${QUEUED}\n`);
    expect(t.writes()).toEqual(["WriteIssueUpdate", "WriteIssueUpdate"]);
    expect(queue()).toMatchObject([{ attempted: true }]);
  });

  it("takes a description that arrived as done and does not send it again", async () => {
    await warm();
    t.file("plan.md", "## Plan\nSteps");
    t.fake.fail({ operation: "WriteIssueUpdate", kind: "drop_after" });
    expect((await t.run("set", "ACME-14", "section=plan.md")).out).toBe(
      "OK ACME-14 section added\n",
    );
    expect(t.writes()).toEqual(["WriteIssueUpdate"]);
  });

  it("finds a create that Linear refuses because its id is used", async () => {
    await warm();
    const hidden: typeof t.world.comments = [];
    t.fake.fail({ operation: "WriteCommentCreate", kind: "timeout_after" });
    // The look-up misses the comment, and it is there again when it is sent once more.
    t.fake.before("WriteFindComment", (w) => {
      hidden.push(...w.comments.splice(0));
      t.fake.before("WriteCommentCreate", (again) => void again.comments.push(...hidden));
    });
    const run = await t.run("comment", "ACME-14", "note.md");
    expect(run.out).toBe("OK ACME-14 commented (14 characters)\n");
    expect(t.writes()).toEqual(["WriteCommentCreate", "WriteCommentCreate"]);
    expect(t.world.comments).toHaveLength(1);
  });
});

describe("an answer in part", () => {
  it.each([
    ["WriteIssueCreate", NEW, 'OK ACME-22 created "Queued work"\n'],
    [
      "WriteCommentCreate",
      ["comment", "ACME-14", "note.md"],
      "OK ACME-14 commented (14 characters)\n",
    ],
    [
      "WriteRelationCreate",
      ["set", "ACME-14", "blocked-by=ACME-3"],
      "OK ACME-14 blocked by ACME-3\n",
    ],
  ])("to %s is looked up, so a create that is there is done", async (operation, args, answer) => {
    await warm();
    t.fake.fail({ operation, kind: "partial" });
    expect((await t.run(...args)).out).toBe(answer);
    expect(t.writes()).toEqual([operation]);
    expect(queue()).toEqual([]);
  });

  it("stays a refusal, not queued, when the look-up after it fails", async () => {
    await warm();
    t.fake.before("WriteCommentCreate", () =>
      t.fake.fail({ operation: "WriteFindComment", kind: "http_500" }),
    );
    t.fake.fail({ operation: "WriteCommentCreate", kind: "graphql_error" });
    const run = await t.run("comment", "ACME-14", "note.md");
    expect(run.out).toBe("FAILED Linear refused: The fake was told to refuse this\n");
    expect(queue()).toEqual([]);
  });
});

describe("a rate limit", () => {
  it.each([
    ["WriteCommentCreate", undefined, ["comment", "ACME-14", "note.md"]],
    ["WriteIssueCreate", 3600, NEW],
    ["WriteTopOrder", undefined, NEW],
  ])("on %s writes and queues nothing", async (operation, retryAfterSec, args) => {
    await warm();
    const issues = t.world.issues.length;
    t.fake.fail({ operation, kind: "rate_limit", retryAfterSec });
    const run = await t.run(...args);
    expect(run.code).toBe(1);
    expect(run.out).toMatch(
      /^FAILED Linear says there were too many requests; nothing was changed/,
    );
    expect(queue()).toEqual([]);
    expect(t.world.issues).toHaveLength(issues);
    expect(t.world.comments).toEqual([]);
  });
});

/** A Linear that answers each call with the next of these: a failure, or data. */
const scripted = (...answers: (LinearError | object)[]) => {
  const asked: string[] = [];
  const next = async <T>(doc: string): Promise<T> => {
    asked.push(/(?:query|mutation) (\w+)/.exec(doc)?.[1] as string);
    const answer = answers.shift();
    if (answer instanceof Error || answer === undefined) throw answer;
    return answer as T;
  };
  return { asked, query: next, mutate: next };
};
const entry = (change: Partial<Entry> = {}): Entry => ({
  op: "issueUpdate",
  ref: "ACME-14",
  what: "change",
  id: "ACME-14",
  input: { description: "Ours" },
  base: { kind: "description", id: "i", hash: textHash("Before") },
  entry: "e1",
  workspace: "w1",
  attempted: false,
  ...change,
});
const fail = (kind: LinearError["kind"]) => new LinearError(kind, `made up: ${kind}`);
const updated = { issueUpdate: { success: true, issue: { identifier: "ACME-14" } } };
/** An issue on which nothing of the change is: the look before a send, and the one after. */
const looked = {
  issue: {
    identifier: "ACME-14",
    description: "Before",
    state: { id: "other" },
    assignee: null,
    labels: { nodes: [] },
  },
};

describe("one delivery", () => {
  it.each(["auth", "rate_limited"] as const)(
    "stops at %s when nothing was written, and keeps the write when something may have been",
    async (kind) => {
      expect(await deliver(scripted(looked, fail(kind)), entry())).toMatchObject({
        status: "stop",
      });
      const twice = scripted(looked, fail("uncertain"), looked, fail(kind));
      expect(await deliver(twice, entry())).toMatchObject({
        status: "keep",
        maybeWritten: true,
      });
    },
  );

  it("keeps a write that never arrived as not attempted", async () => {
    expect(await deliver(scripted(looked, fail("unreachable")), entry())).toMatchObject({
      status: "keep",
      maybeWritten: false,
    });
  });

  it("gives up at once at forbidden", async () => {
    const client = scripted(looked, fail("forbidden"));
    expect(await deliver(client, entry())).toMatchObject({ status: "refused", rejected: false });
    expect(client.asked).toEqual(["WriteReadIssue", "WriteIssueUpdate"]);
  });

  it("looks once at rejected and gives up when the change is not there", async () => {
    const client = scripted(looked, fail("rejected"), looked);
    expect(await deliver(client, entry())).toMatchObject({
      status: "refused",
      rejected: true,
      error: { message: "made up: rejected" },
    });
    expect(client.asked).toEqual(["WriteReadIssue", "WriteIssueUpdate", "WriteLookIssue"]);
  });

  it("keeps a write whose answer was lost when the look after a refused resend fails", async () => {
    const lost = [looked, fail("uncertain"), looked, fail("rejected"), fail("uncertain")];
    const client = scripted(...lost);
    expect(await deliver(client, entry())).toMatchObject({ status: "keep", maybeWritten: true });
    const sent = ["WriteReadIssue", "WriteIssueUpdate"];
    expect(client.asked).toEqual([...sent, ...sent, "WriteLookIssue"]);
  });

  it.each(["rejected", "forbidden"] as const)(
    "says it is not known, and does not keep it, when that look is answered with %s",
    async (kind) => {
      const lost = [looked, fail("uncertain"), looked, fail("rejected"), fail(kind)];
      const client = scripted(...lost);
      expect(await deliver(client, entry())).toMatchObject({
        status: "refused",
        error: { message: expect.stringMatching(/^it is not known whether/) },
      });
    },
  );

  it("treats an answer without success as a refusal", async () => {
    const no = { issueUpdate: { success: false, issue: null } };
    const client = scripted(looked, no, looked);
    expect(await deliver(client, entry())).toMatchObject({
      status: "refused",
      error: { message: "Linear did not do it" },
    });
  });

  it("sends a change whose text is already there, when it was never sent before", async () => {
    const change = entry({
      input: { description: "Ours" },
      base: { kind: "description", id: "i", hash: textHash("Before") },
    });
    const there = { issue: { identifier: "ACME-14", description: " Ours\n" } };
    const client = scripted(there, updated);
    expect(await deliver(client, change)).toMatchObject({ status: "done" });
    expect(client.asked).toEqual(["WriteReadIssue", "WriteIssueUpdate"]);
    // The same, sent before: the text shows that it arrived.
    const again = scripted(there);
    expect(await deliver(again, { ...change, attempted: true })).toMatchObject({ status: "done" });
    expect(again.asked).toEqual(["WriteReadIssue"]);
  });
});

describe("processes", () => {
  it("send each waiting write once when two flush at the same time", async () => {
    await warm();
    for (const id of ["ACME-13", "ACME-14", "ACME-16"]) await t.away("comment", id, "note.md");
    const both = await Promise.all([t.child(...FLUSH).done, t.child(...FLUSH).done]);
    expect(both.map((r) => r.code)).toEqual([2, 2]);
    expect(t.writes()).toHaveLength(3);
    expect(t.world.comments).toHaveLength(3);
    expect(queue()).toEqual([]);
  });

  it.each([
    ["before Linear saw it", "timeout_before", 0],
    ["after Linear made it", "timeout_after", 1],
  ] as const)("loses and doubles nothing when stopped %s", async (_name, kind, there) => {
    await warm();
    t.env.DEVFLOW_TIMEOUT_MS = "30000";
    t.fake.fail({ operation: "WriteIssueCreate", kind });
    const child = t.child(...NEW);
    await until(() => t.writes().length === 1 && made().length === there);
    child.kill();
    await child.done;
    expect(queue()).toMatchObject([{ op: "issueCreate", attempted: true }]);
    await t.run(...FLUSH);
    expect(made()).toHaveLength(1);
    expect(queue()).toEqual([]);
  });

  it("leave an entry marked as sent when stopped while sending what waits", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    expect(queue()).toMatchObject([{ attempted: false }]);
    t.env.DEVFLOW_TIMEOUT_MS = "30000";
    t.fake.fail({ operation: "WriteCommentCreate", kind: "timeout_after" });
    const child = t.child(...FLUSH);
    await until(() => t.world.comments.length === 1);
    child.kill();
    await child.done;
    expect(queue()).toMatchObject([{ attempted: true }]);
    await t.run(...FLUSH);
    expect(t.writes()).toEqual(["WriteCommentCreate"]);
    expect(queue()).toEqual([]);
  });

  it("do not send or overtake a write that another one is sending", async () => {
    await warm();
    t.fake.fail({ operation: "WriteCommentCreate", kind: "timeout_before" });
    const first = t.child("comment", "ACME-14", "note.md");
    await until(() => t.writes().length === 1);
    // The second starts after the first has flushed nothing, and waits for its turn to send.
    const second = t.run("comment", "ACME-13", "note.md");
    const both = await Promise.all([first.done, second]);
    expect(both.map((r) => r.out)).toEqual([
      "OK ACME-14 commented (14 characters)\n",
      "OK ACME-13 commented (14 characters)\n",
    ]);
    // Sent by the one that asked for it, not by the other one's flush.
    expect(both[1]?.err).toBe("");
    expect(t.writes()).toHaveLength(3);
    expect(t.world.comments.map((c) => c.issueId)).toEqual([uid(8, 14), uid(8, 13)]);
    // The first write is held on the wire for a whole time limit, in a process of its own.
  }, 10_000);

  it("send a write that was stored and never sent", async () => {
    await warm();
    await t.away("comment", "ACME-14", "note.md");
    const stored = queue().map((e) => ({ ...e, attempted: true }));
    writeFileSync(t.stateFile("queue"), JSON.stringify(stored));
    await t.run(...FLUSH);
    expect(t.fake.requests.map((r) => r.operation)).toContain("WriteFindComment");
    expect(t.world.comments).toHaveLength(1);
  });
});

describe("what is kept", () => {
  it("never holds the key and is private", async () => {
    await warm();
    await t.run("show", "ACME-16", "body");
    t.file("plan.md", "## Plan\nSteps");
    await t.run("set", "ACME-14", "section=plan.md");
    await t.away("comment", "ACME-99", "note.md");
    await t.run(...FLUSH);
    await t.away("comment", "ACME-14", "note.md");
    const dir = dirname(t.stateFile("queue"));
    const files = readdirSync(dir).sort();
    expect(files).toEqual(["fetched.json", "ids.json", "queue.json", "rejected.json"]);
    for (const file of files) {
      expect(mode(join(dir, file)), file).toBe(0o600);
      expect(readFileSync(join(dir, file), "utf8"), file).not.toContain(KEY);
    }
    // The positive control: the key was really sent.
    expect(t.fake.requests[0]?.authorization).toBe(KEY);
  });

  const LATE =
    "status and label changes are not sent later; look at the issue and make the change again";

  it.each([
    ["stateId", uid(3, 5)],
    ["addedLabelIds", [uid(4, 1)]],
    ["removedLabelIds", [uid(4, 1)]],
    ["assigneeId", uid(2, 1)],
  ])("never holds or sends an update with %s", async (field, value) => {
    const write = {
      op: "issueUpdate" as const,
      ref: "ACME-14",
      what: "change",
      id: "ACME-14",
      input: { [field]: value },
    };
    const none = undefined as never;
    await expect(sendWrite(none, none, none, write)).rejects.toThrow(LATE);
    await warm();
    // As an older version left it: one never sent, and one that may have arrived.
    const old = { ...write, workspace: uid(0, 1) };
    createState(dirname(t.stateFile("queue"))).write("queue", [
      { ...old, entry: "e1", attempted: false },
      { ...old, entry: "e2", attempted: true },
    ]);
    const flush = await t.run(...FLUSH);
    expect(flush.err).toContain(`not sent, kept in "rejected": change (ACME-14): ${LATE}\n`);
    expect(rejected().map((r) => r.why)).toEqual([LATE, LATE]);
    expect(queue()).toEqual([]);
    // Nothing about the issue was asked, let alone changed.
    expect(t.fake.requests.map((r) => r.operation)).toEqual(["IdsOrganization"]);
  });

  it("still sends a waiting new issue with its state and labels", async () => {
    await warm();
    await t.away(...NEW, "--area", "web");
    expect(queue()[0]?.input).toMatchObject({ stateId: expect.any(String) });
    expect(queue()[0]?.input).toHaveProperty("labelIds");
    await t.run(...FLUSH);
    expect(rejected()).toEqual([]);
    expect(made()).toHaveLength(1);
  });
});
