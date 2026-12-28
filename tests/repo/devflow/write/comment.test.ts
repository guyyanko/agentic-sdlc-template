import { join } from "node:path";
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

describe("comment", () => {
  it("posts the text of the file and counts its characters", async () => {
    t.file("note.md", "Done: ünï 🚀");
    const run = await t.run("comment", "acme-14", "note.md");
    expect(run).toEqual({ code: 0, out: "OK ACME-14 commented (11 characters)\n", err: "" });
    expect(t.world.comments).toMatchObject([{ body: "Done: ünï 🚀", issueId: uid(8, 14) }]);
  });

  it.each([[[]], [["ACME-14"]], [["ACME-14", "a", "b"]], [["14", "a"]]])(
    "exits 2 for %j",
    async (args) => {
      expect((await t.run("comment", ...args)).code).toBe(2);
      expect(t.fake.requests).toEqual([]);
    },
  );

  it("refuses a file outside the allowed folders", async () => {
    const run = await t.run("comment", "ACME-14", join(import.meta.dirname, "helpers.ts"));
    expect(run.out).toMatch(/^REFUSED outside the project and the temporary folders/);
    expect(t.world.comments).toEqual([]);
  });

  it("refuses a text that holds the key", async () => {
    t.file("note.md", `key: ${KEY}`);
    expect((await t.run("comment", "ACME-14", "note.md")).out).toMatch(/^REFUSED the text holds/);
    expect(t.fake.requests).toEqual([]);
  });

  it("refuses a text that holds a key-shaped text split by colour codes", async () => {
    t.file("note.md", `log: ${SHAPED.slice(0, 8)}\x1b[01;31m\x1b[K${SHAPED.slice(8)}\x1b[m`);
    const run = await t.run("comment", "ACME-14", "note.md");
    expect(run.out).toMatch(/^REFUSED the text holds a Linear key/);
    expect(t.fake.requests).toEqual([]);
  });

  it("refuses a text that holds a whole key inside a terminal link", async () => {
    t.file("note.md", `see \x1b]8;;https://example.com/?k=${SHAPED}\x1b\\docs\x1b]8;;\x1b\\`);
    const run = await t.run("comment", "ACME-14", "note.md");
    expect(run.out).toMatch(/^REFUSED the text holds a Linear key/);
    expect(t.fake.requests).toEqual([]);
  });

  it("fails and queues nothing when Linear is away and the workspace is not known", async () => {
    t.file("note.md", "Hello");
    const run = await t.away("comment", "ACME-14", "note.md");
    expect(run.out).toMatch(/^FAILED nothing was queued or changed: Linear cannot be reached/);
    expect(t.state("queue")).toEqual([]);
  });

  it("passes a refusal on and keeps nothing", async () => {
    t.file("note.md", "Hello");
    const run = await t.run("comment", "ACME-99", "note.md");
    expect(run.out).toBe("FAILED Linear refused: Entity not found: Issue\n");
    expect(t.state("queue")).toEqual([]);
    expect(t.state("rejected")).toEqual([]);
    // The look before the post is what finds that there is no such issue.
    expect(t.writes()).toEqual([]);
    expect(t.fake.requests.map((r) => r.operation)).toContain("WriteReadIssue");
  });
});
