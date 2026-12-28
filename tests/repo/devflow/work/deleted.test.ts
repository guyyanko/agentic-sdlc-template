// An issue that is in Linear's trash, or archived: `show` says so and `claim` refuses it.
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import { runCli } from "../fake/index.ts";
import { asked, list, queue, withRig } from "./helpers.ts";

const rigged = withRig();

const ARCHIVED_AT = "2026-01-06T09:00:00.000Z";
const CLAIM = ["claim", "ACME-14", "--kind", "feat", "--area", "web"];
const DELETED_LINE = "deleted: yes, it is in Linear's trash";
const NOTE = "note: ACME-14 is deleted in Linear\n";

/** ACME-14 as the person's trial found a deleted issue: trashed and archived. */
function trash() {
  const issue = rigged().issue(14);
  Object.assign(issue, { trashed: true, archivedAt: ARCHIVED_AT });
  issue.description = "## Spec\nMade-up text.\n";
  return issue;
}
const archive = () => Object.assign(rigged().issue(14), { archivedAt: ARCHIVED_AT });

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
