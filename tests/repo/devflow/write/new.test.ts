import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, uid } from "../fake/index.ts";
import { KEY, type Rig, rig, SHAPED } from "./helpers.ts";

let t: Rig;
beforeEach(async () => {
  t = await rig();
});
afterEach(async () => {
  await t.fake.close();
  cleanup();
});

const task = (...more: string[]) => ["new", "Add a login page", "--type", "task", ...more];
const sent = (operation: string) =>
  t.fake.requests.filter((r) => r.operation === operation).map((r) => r.variables.input);

describe("new", () => {
  it("creates the issue with every option, in Backlog, and answers with its number", async () => {
    t.file("body.md", "## Spec\nA made-up page.\n");
    const run = await t.run(
      ...["new", "  Add a login page ", "--type", "workPackage", "--parent", "acme-11"],
      ...["--project", "Harbor", "--milestone", "M2", "--priority", "high", "--body", "body.md"],
      ...["--kind", "feat", "--size", "small", "--area", "web,db", "--label", "needs-you"],
    );
    expect(run).toEqual({ code: 0, out: 'OK ACME-21 created "Add a login page"\n', err: "" });
    const made = t.issue(21);
    expect(made).toMatchObject({
      title: "Add a login page",
      description: "## Spec\nA made-up page.\n",
      priority: 2,
      stateId: uid(3, 1),
      parentId: uid(8, 11),
      projectId: uid(6, 1),
      projectMilestoneId: uid(7, 3),
      assigneeId: null,
    });
    const names = made.labelIds.map((id) => t.world.labels.find((l) => l.id === id)?.name);
    expect(names.sort()).toEqual(["db", "feat", "needs-you", "small", "web", "work-package"]);
  });

  it("puts the issue after the highest one of the team and says to keep that order", async () => {
    const highest = Math.max(...t.world.issues.map((i) => i.sortOrder));
    await t.run(...task());
    expect(t.issue(21).sortOrder).toBe(highest + 1);
    expect(sent("WriteIssueCreate")[0]).toMatchObject({ preserveSortOrderOnCreate: true });
    expect(t.issue(21).id).toBe((sent("WriteIssueCreate")[0] as { id: string }).id);
  });

  it.each([
    [["--priority", "urgent"], 1],
    [["--priority", "medium"], 3],
    [["--priority", "low"], 4],
    [["--priority", "none"], 0],
    [[], 0],
  ])("takes %j as priority %i", async (args, priority) => {
    await t.run(...task(...args));
    expect(t.issue(21).priority).toBe(priority);
  });

  it.each([
    [["--type", "epic"], "--type epic is unknown; allowed: request, workPackage, needsYou, task"],
    [["--type", "constructor"], "--type constructor is unknown; allowed: request"],
    [["--type", "task", "--kind", "x"], "--kind x is unknown; allowed: feat, bug-fix"],
    [["--type", "task", "--size", "x"], "--size x is unknown; allowed: small, medium, large"],
    [["--type", "task", "--area", "web,x"], "--area x is unknown; allowed: web, db"],
    [["--type", "task", "--priority", "x"], "--priority is one of urgent, high, medium, low, none"],
    [["--type", "task", "--milestone", "M1"], "--milestone needs --project"],
    [["--type", "task", "--type", "task"], "--type is there twice"],
    [["--type", "task", "--colour", "red"], "unknown option --colour"],
    [["--type", "task", "--body"], "--body needs a value"],
    [["--type", "task", "second title"], "new takes one title"],
    [["--type", "task", "--blocked-by", "nothing"], "not an issue id: nothing"],
    [[], "--type is needed"],
  ])("exits 2 for %j and asks Linear nothing", async (args, message) => {
    const run = await t.run("new", "A title", ...args);
    expect(run.code).toBe(2);
    expect(run.err).toContain(message);
    expect(t.fake.requests).toEqual([]);
  });

  it.each([
    ["", 2],
    ["   ", 2],
    ["two\nlines", 2],
    ["a\u2028b", 2],
    ["x".repeat(201), 2],
    ["x".repeat(200), 0],
  ])("takes a title of one line of 1 to 200 characters: %j", async (title, code) => {
    expect((await t.run("new", title, "--type", "task")).code).toBe(code);
  });

  it.each([KEY, SHAPED])("refuses a title that holds a key: %s", async (secret) => {
    const run = await t.run("new", `Use ${secret} here`, "--type", "task");
    expect(run.out).toBe("REFUSED the title holds a Linear key\n");
    expect(t.fake.requests).toEqual([]);
  });

  it("refuses a type that needs a project when there is none", async () => {
    const run = await t.run("new", "A package", "--type", "workPackage");
    expect(run).toMatchObject({
      code: 1,
      out: "REFUSED an issue of the type workPackage needs --project\n",
    });
    expect(t.fake.requests).toEqual([]);
  });

  it("sets each blocker, the named issue blocking the new one", async () => {
    const run = await t.run(...task("--blocked-by", "ACME-3", "--blocked-by", "ACME-13"));
    expect(run.code).toBe(0);
    const made = t.issue(21).id;
    expect(t.world.relations.slice(1)).toMatchObject([
      { type: "blocks", issueId: uid(8, 3), relatedIssueId: made },
      { type: "blocks", issueId: uid(8, 13), relatedIssueId: made },
    ]);
  });

  it("says what was created when a blocker cannot be set, and still sets the others", async () => {
    const run = await t.run(...task("--blocked-by", "ACME-99", "--blocked-by", "ACME-3"));
    expect(run.code).toBe(1);
    expect(run.out).toMatch(
      /^FAILED ACME-21 was created, but the blocker ACME-99 was not set: Linear refused: /,
    );
    expect(t.world.relations.at(-1)).toMatchObject({ issueId: uid(8, 3) });
  });

  it("fails and queues nothing when the names are not known and Linear is away", async () => {
    const run = await t.away(...task());
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/^FAILED nothing was queued or changed: Linear cannot be reached/);
    expect(t.state("queue")).toEqual([]);
  });

  it("passes on a refusal because of a label in one line, keeps nothing and looks up again", async () => {
    await t.run(...task("--label", "web"));
    const web = t.world.labels.find((l) => l.name === "web");
    if (web) web.retired = true;
    const before = t.writes().length;
    const run = await t.run(...task("--label", "web"));
    expect(run.out).toBe("FAILED Linear refused: the label is retired\n");
    expect(t.writes().length - before).toBe(1);
    expect(t.state("queue")).toEqual([]);
    expect(t.state("ids")).toEqual({});
  });
});
