import { appendFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../../../../scripts/devflow/core/context.ts";
import { createState, textHash } from "../../../../scripts/devflow/core/state.ts";
import { command as set } from "../../../../scripts/devflow/linear/commands/set.ts";
import { recordText } from "../../../../scripts/devflow/linear/write.ts";
import { cleanup, uid } from "../fake/index.ts";
import { ADA, ADA_SECOND, GRACE, KEY, type Rig, rig, SHAPED } from "./helpers.ts";

let t: Rig;
beforeEach(async () => {
  t = await rig();
});
afterEach(async () => {
  await t.fake.close();
  cleanup();
});

/** Runs `show ID body` and returns the file it names. */
async function show(number: number): Promise<string> {
  const run = await t.run("show", `ACME-${number}`, "body");
  expect(run.code, `${run.out}${run.err}`).toBe(0);
  return /^full text: (.+)$/m.exec(run.out)?.[1] as string;
}
/** What is recorded for a file. */
const recorded = (file: string) =>
  t.state<{ files?: Record<string, { hash: string }> }>("fetched").files?.[file]?.hash;
const updates = () =>
  t.fake.requests.filter((r) => r.operation === "WriteIssueUpdate").map((r) => r.variables);
const label = (name: string) => t.world.labels.find((l) => l.name === name)?.id as string;

describe("set", () => {
  it("sends state, labels, assignee and description in one update, with no labelIds", async () => {
    const file = await show(14);
    writeFileSync(file, "New text\n");
    const run = await t.run(
      ...["set", "ACME-14", "state=inProgress", "+web", "-work-package", "assignee=me"],
      `body=${file}`,
    );
    expect(run.out).toBe(
      "OK ACME-14 state In Progress, +web, -work-package, assignee me, description replaced\n",
    );
    expect(updates()).toHaveLength(1);
    expect(updates()[0]?.input).toEqual({
      stateId: uid(3, 3),
      addedLabelIds: [label("web")],
      removedLabelIds: [label("work-package")],
      assigneeId: ADA,
      description: "New text\n",
    });
    expect(t.issue(14)).toMatchObject({ assigneeId: ADA, labelIds: [label("web")] });
  });

  it.each(["inReview", "In Review", "in review"])("takes the state as %j", async (state) => {
    expect((await t.run("set", "ACME-14", `state=${state}`)).code).toBe(0);
    expect(t.issue(14).stateId).toBe(uid(3, 4));
  });

  it.each([
    [["state=Done", "state=Todo"], "state is there twice"],
    [["+web", "-Web"], "the label web is both added and removed"],
    [["body=a", "section=b"], "body and section cannot go together"],
    [["assignee=grace"], "assignee is me or none"],
    [["blocked-by=ACME-1", "blocked-by=ACME-2"], "blocked-by is there twice"],
    [["priority=high"], "cannot set priority=high"],
    [["state="], "state= needs a value"],
    [["--web"], "cannot set --web"],
    [[], "set needs at least one change"],
  ])("exits 2 for %j and asks Linear nothing", async (args, message) => {
    const run = await t.run("set", "ACME-14", ...args);
    expect(run.code).toBe(2);
    expect(run.err).toContain(message);
    expect(t.fake.requests).toEqual([]);
  });

  it("makes the named issue block this one", async () => {
    const run = await t.run("set", "ACME-14", "blocked-by=ACME-13");
    expect(run.out).toBe("OK ACME-14 blocked by ACME-13\n");
    expect(t.world.relations.at(-1)).toMatchObject({
      type: "blocks",
      issueId: uid(8, 13),
      relatedIssueId: uid(8, 14),
    });
  });

  it("answers OK for a blocker that is there and makes no second relation", async () => {
    const run = await t.run("set", "ACME-10", "blocked-by=ACME-3");
    expect(run.out).toBe("OK ACME-10 already blocked by ACME-3\n");
    expect(t.writes()).toEqual([]);
    expect(t.world.relations).toHaveLength(1);
  });

  it.each(["ACME-14", uid(8, 14)])(
    "does not let an issue block itself, named %s",
    async (other) => {
      const run = await t.run("set", "ACME-14", `blocked-by=${other}`);
      expect(run.out).toBe("REFUSED an issue cannot block itself\n");
      expect(t.writes()).toEqual([]);
    },
  );

  it("says that the change was made when the blocker after it fails", async () => {
    const run = await t.run("set", "ACME-14", "+web", "blocked-by=ACME-99");
    expect(run.out).toMatch(
      /^FAILED ACME-14 was changed, but the blocker ACME-99 was not set: Linear refused/,
    );
    expect(t.issue(14).labelIds).toContain(label("web"));
  });

  it("does not say that the issue was changed when its status was there already", async () => {
    t.issue(14).stateId = uid(3, 4);
    const run = await t.run(
      ...["set", "ACME-14", "state=inReview", "from=inProgress", "blocked-by=ACME-99"],
    );
    expect(run.out).toMatch(/^FAILED Linear refused/);
    expect(run.out).not.toContain("changed, but");
  });

  it("refuses to give away or take over an issue that someone else has", async () => {
    for (const value of ["me", "none"]) {
      const run = await t.run("set", "ACME-12", `assignee=${value}`, "+web");
      expect(run.out).toBe("REFUSED ACME-12 is assigned to grace\n");
    }
    expect(t.issue(12).assigneeId).toBe(GRACE);
    expect(t.writes()).toEqual([]);
  });

  it("changes the assignee of an issue of the person's second account", async () => {
    expect(t.issue(15).assigneeId).toBe(ADA_SECOND);
    expect((await t.run("set", "ACME-15", "assignee=none")).out).toBe("OK ACME-15 assignee none\n");
    expect(t.issue(15).assigneeId).toBeNull();
  });

  it("refuses assignee=me when the key's user is not in me", async () => {
    t.env.DEVFLOW_ME = ADA_SECOND;
    const run = await t.run("set", "ACME-14", "assignee=me");
    expect(run.out).toBe('REFUSED the user of this key is not in "me", so nothing was changed\n');
    expect(t.writes()).toEqual([]);
  });

  it("stores nothing of a set with an assignee when Linear is away", async () => {
    await t.run("set", "ACME-14", "+web", "state=todo");
    const run = await t.away("set", "ACME-14", "assignee=me", "+db", "blocked-by=ACME-3");
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/^FAILED nothing was queued or changed/);
    expect(t.state("queue")).toEqual([]);
  });

  it("does not send an assignee change past older changes that wait", async () => {
    t.file("note.md", "A made-up note");
    await t.run("comment", "ACME-14", "note.md");
    await t.away("comment", "ACME-14", "note.md");
    // The flush cannot send the old change, so it still waits.
    t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 2 });
    const run = await t.run("set", "ACME-14", "assignee=me");
    expect(run.out).toBe(
      "FAILED older changes are still waiting to be sent; nothing was changed\n",
    );
    expect(t.issue(14).assigneeId).toBeNull();
  });

  it("replaces a description only from the file it was read into, and then once more", async () => {
    t.issue(14).description = "Old";
    t.file("a.md", "First");
    const early = await t.run("set", "ACME-14", "body=a.md");
    expect(early.out).toBe(
      'REFUSED run "show ACME-14 body" first, then change and send the file it names\n',
    );
    const file = await show(14);
    writeFileSync(file, "First");
    expect((await t.run("set", "ACME-14", `body=${file}`)).code).toBe(0);
    expect(recorded(file)).toBe(textHash("First"));
    writeFileSync(file, "Second");
    expect((await t.run("set", "ACME-14", `body=${file}`)).code).toBe(0);
    expect(t.issue(14).description).toBe("Second");
  });

  it("lets a line added after the fetched file stand on its own", async () => {
    t.issue(14).description = "Old";
    const file = await show(14);
    appendFileSync(file, "New\n");
    expect((await t.run("set", "ACME-14", `body=${file}`)).code).toBe(0);
    expect(t.issue(14).description).toBe("Old\nNew");
    expect(recorded(file)).toBe(textHash("Old\nNew"));
  });

  it.each([
    ["no line end", "Old"],
    ["one line end", "Old\n"],
    ["two line ends", "Old\n\n"],
  ])("keeps a description with %s when the fetched file is sent back", async (_name, live) => {
    t.issue(14).description = live;
    const file = await show(14);
    expect(readFileSync(file, "utf8")).toBe(live === "Old" ? "Old\n" : live);
    expect((await t.run("set", "ACME-14", `body=${file}`, "+web")).code).toBe(0);
    expect((await t.run("set", "ACME-14", `body=${file}`)).code).toBe(0);
    expect(t.issue(14).description).toBe(live);
    expect(updates().map((u) => (u.input as { description: string }).description)).toEqual([
      live,
      live,
    ]);
  });

  it("refuses an empty description's file as it is, and keeps the line end of a new text", async () => {
    t.issue(14).description = "";
    const file = await show(14);
    expect(readFileSync(file, "utf8")).toBe("");
    const empty = await t.run("set", "ACME-14", `body=${file}`);
    expect(empty.out).toMatch(/^REFUSED the file is empty/);
    appendFileSync(file, "New\n");
    expect((await t.run("set", "ACME-14", `body=${file}`)).code).toBe(0);
    expect(t.issue(14).description).toBe("New\n");
  });

  it("refuses to replace a description that was changed in Linear", async () => {
    const file = await show(14);
    t.issue(14).description = "Changed by hand";
    writeFileSync(file, "Mine");
    for (const extra of [[], ["assignee=me"]]) {
      const run = await t.run("set", "ACME-14", `body=${file}`, ...extra);
      expect(run.out).toBe(
        'REFUSED the description changed in Linear since this file was fetched; run "show ACME-14 body" again and redo your change in the new file\n',
      );
    }
    expect(t.issue(14).description).toBe("Changed by hand");
    expect(t.writes()).toEqual([]);
  });

  it("adds a section after a text that was changed in Linear, and keeps that text", async () => {
    await show(14);
    t.issue(14).description = "Changed by hand";
    t.file("plan.md", "## Plan\nSteps\n");
    const run = await t.run("set", "ACME-14", "section=plan.md");
    expect(run.out).toBe("OK ACME-14 section added\n");
    expect(t.issue(14).description).toBe("Changed by hand\n\n## Plan\nSteps\n");
  });

  it.each([[[]], [["assignee=me"]]])(
    "does not count a text as read after adding a section (%j), so an old body is refused",
    async (extra) => {
      t.issue(14).description = "v1";
      const file = await show(14);
      const before = recorded(file);
      t.issue(14).description = "v1, edited by grace";
      t.file("plan.md", "## Plan\nSteps\n");
      expect((await t.run("set", "ACME-14", "section=plan.md", ...extra)).code).toBe(0);
      // Nothing was read into the section's own file, so it cannot replace the description.
      expect(recorded(realpathSync(join(t.cwd, "plan.md")))).toBeUndefined();
      expect((await t.run("set", "ACME-14", "body=plan.md", ...extra)).out).toBe(
        'REFUSED run "show ACME-14 body" first, then change and send the file it names\n',
      );
      expect(before).toBe(textHash("v1"));
      expect(recorded(file)).toBe(before);
      writeFileSync(file, "v1, edited by ada");
      const run = await t.run("set", "ACME-14", `body=${file}`);
      expect(run.out).toMatch(/^REFUSED the description changed in Linear since this file was/);
      expect(t.issue(14).description).toBe("v1, edited by grace\n\n## Plan\nSteps\n");
    },
  );

  it("records nothing for an added section, even one that names a file", async () => {
    const file = realpathSync(join(t.cwd, t.file("plan.md", "## Plan\nSteps\n")));
    const ctx = { state: createState(dirname(t.stateFile("fetched"))), err: () => {} };
    const base = { kind: "description" as const, id: t.issue(14).id, hash: textHash("v1"), file };
    const returned = { description: "v2" };
    await recordText(ctx as unknown as Ctx, { base, appended: true }, returned);
    expect(recorded(file)).toBeUndefined();
    // The same without the mark is recorded, so the check above can fail.
    await recordText(ctx as unknown as Ctx, { base }, returned);
    expect(recorded(file)).toBe(textHash("v2"));
  });

  it.each([
    ["the key in use", KEY],
    ["text shaped like a key", SHAPED],
  ])("refuses a section when the description holds %s, and stores nothing", async (_n, secret) => {
    await t.run("set", "ACME-14", "state=todo");
    t.issue(14).description = `Example: ${secret}`;
    t.file("plan.md", "## Plan\nSteps\n");
    t.fake.fail({ operation: "WriteIssueUpdate", kind: "http_500", times: 2 });
    for (const extra of [[], ["assignee=me"]]) {
      const run = await t.run("set", "ACME-14", "section=plan.md", ...extra);
      expect(run.out).toBe(
        "REFUSED the description of ACME-14 holds a Linear key or text like one; remove it in Linear\n",
      );
    }
    expect(t.state("queue")).toEqual([]);
    expect(t.issue(14).description).toBe(`Example: ${secret}`);
    expect(t.writes()).toEqual(["WriteIssueUpdate"]);
  });

  it("sends a label once when it is named in two spellings", async () => {
    await t.run("set", "ACME-14", "+web", "+Web", "-db", "-DB");
    expect(updates()[0]?.input).toEqual({
      addedLabelIds: [label("web")],
      removedLabelIds: [label("db")],
    });
  });

  it.each([
    ["## Plan\nAgain\n", 'REFUSED the section "## plan" is there already\n'],
    ["Plan\n", 'REFUSED the new section must start with a "## Name" line\n'],
  ])("refuses the section %j", async (section, answer) => {
    t.issue(14).description = "## Plan\nSteps\n";
    t.file("plan.md", section);
    expect((await t.run("set", "ACME-14", "section=plan.md")).out).toBe(answer);
    expect(t.writes()).toEqual([]);
  });

  it("reads the text file only from the allowed folders", async () => {
    const outside = join(import.meta.dirname, "helpers.ts");
    const run = await t.run("set", "ACME-14", `section=${outside}`);
    expect(run.out).toMatch(/^REFUSED outside the project and the temporary folders/);
    expect(t.fake.requests).toEqual([]);
  });
});

describe("set holder=me", () => {
  const DONE = ["set", "ACME-14", "state=done", "holder=me"];

  it("refuses an issue that another person holds, in the same words, and changes nothing", async () => {
    Object.assign(t.issue(14), { assigneeId: GRACE });
    const state = t.issue(14).stateId;
    const run = await t.run(...DONE);
    expect([run.code, run.out]).toEqual([
      1,
      "REFUSED ACME-14 is assigned to grace; nothing was changed\n",
    ]);
    expect(updates()).toEqual([]);
    expect([t.issue(14).stateId, t.issue(14).assigneeId]).toEqual([state, GRACE]);
  });

  it.each([
    ["nobody", null],
    ["me", ADA_SECOND],
  ])("changes an issue that %s holds, and no assignee", async (_, assigneeId) => {
    Object.assign(t.issue(14), { assigneeId });
    const run = await t.run(...DONE);
    expect(run.out).toBe("OK ACME-14 state Done\n");
    expect(updates()).toEqual([expect.objectContaining({ input: { stateId: uid(3, 5) } })]);
    expect(t.issue(14).assigneeId).toBe(assigneeId);
  });

  it('says the set-up is wrong, not that the issue is held, when the key\'s user is not in "me"', async () => {
    Object.assign(t.issue(14), { assigneeId: GRACE });
    t.env.DEVFLOW_ME = ADA_SECOND;
    const run = await t.run(...DONE);
    expect(run.out).toBe('REFUSED the user of this key is not in "me", so nothing was changed\n');
    expect(updates()).toEqual([]);
  });

  it.each([
    [["holder=me"], "holder needs state="],
    [["holder=me", "+web"], "holder needs state="],
    [["state=done", "holder=none"], "holder is me"],
  ])("exits 2 for %j and asks Linear nothing", async (args, message) => {
    const run = await t.run("set", "ACME-14", ...args);
    expect(run.code).toBe(2);
    expect(run.err).toContain(message);
    expect(t.fake.requests).toEqual([]);
  });

  it("is named in the usage text of set", () => {
    expect(set.usage).toContain("holder=me");
  });
});

describe("set when only the blocker waits", () => {
  /** The look for the blocker fails, so the blocker waits and everything before it is made. */
  const blockerWaits = () => t.fake.fail({ operation: "WriteBlockers", kind: "http_500" });
  const UUID = uid(8, 3);

  it.each([
    ["state=inReview", "state In Review"],
    ["+web", "+web"],
    ["-work-package", "-work-package"],
    ["assignee=me", "assignee me"],
    ["section=plan.md", "section added"],
  ])("says what was changed for %s, and that the blocker is queued", async (change, done) => {
    t.file("plan.md", "## Plan\nSteps\n");
    blockerWaits();
    const run = await t.run("set", "ACME-14", change, "blocked-by=ACME-3");
    expect(run.out).toBe(`OK ACME-14 ${done}; blocker ACME-3 is queued\n`);
    expect(run.code).toBe(0);
    expect(t.state<unknown[]>("queue")).toHaveLength(1);
  });

  it.each(["ACME-3", UUID])("never cuts the part about the blocker %s", async (blocker) => {
    const names = [1, 2, 3].map((n) => `made-up-${n}-${"x".repeat(90)}`);
    const [template] = t.world.labels;
    for (const [n, name] of names.entries()) {
      t.world.labels.push({
        ...(template as (typeof t.world.labels)[number]),
        id: uid(4, 80 + n),
        name,
      });
    }
    blockerWaits();
    const run = await t.run(
      ...["set", "ACME-14", ...names.map((n) => `+${n}`)],
      `blocked-by=${blocker}`,
    );
    const line = run.out.trimEnd();
    expect(Array.from(line)).toHaveLength(200);
    expect(line.startsWith("OK ACME-14 +made-up-1-xxx")).toBe(true);
    expect(line.endsWith(`…; blocker ${blocker} is queued`)).toBe(true);
  });

  it("answers only that it is queued when everything waits", async () => {
    // The workspace is remembered, so that the changes can wait.
    expect((await t.run("set", "ACME-16", "+web")).code).toBe(0);
    t.file("plan.md", "## Plan\nSteps\n");
    // The update gets no answer and the look after it fails, so it waits, and the blocker behind it.
    t.fake.before("WriteIssueUpdate", () => {
      t.fake.fail({ operation: "WriteReadIssue", kind: "http_500" });
    });
    t.fake.fail({ operation: "WriteIssueUpdate", kind: "timeout_before" });
    const run = await t.run("set", "ACME-14", "section=plan.md", "blocked-by=ACME-3");
    expect(run.out).toBe(
      "OK ACME-14 queued: Linear cannot be reached; the next devflow command that reaches it sends this\n",
    );
    expect(t.state<unknown[]>("queue")).toHaveLength(2);
  });

  it("answers only that it is queued for a blocker alone", async () => {
    blockerWaits();
    const run = await t.run("set", "ACME-14", "blocked-by=ACME-3");
    expect(run.out).toMatch(/^OK ACME-14 queued: /);
  });
});
