import { appendFileSync, existsSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as stateModule from "../../../../scripts/devflow/core/state.ts";
import type { World } from "../fake/index.ts";
import { uid } from "../fake/index.ts";
import { KEY, type Rig, SHAPED } from "../write/helpers.ts";
import { asked, queue, rejected, withRig } from "./helpers.ts";

const rigged = withRig();

const HARBOR = uid(6, 1);
const CREATE = "WorkDocumentCreate";
const UPDATE = "WorkDocumentUpdate";

function add(t: Rig, n: number, change: Partial<World["documents"][number]> = {}) {
  const made = {
    id: uid(10, n),
    title: "Notes",
    content: "Old text\n",
    projectId: HARBOR as string | null,
    issueId: null as string | null,
    creatorId: uid(2, 1),
    createdAt: "2026-01-05T09:00:00.000Z",
    updatedAt: "2026-01-05T09:00:00.000Z",
    archivedAt: null,
    ...change,
  };
  t.world.documents.push(made);
  return made;
}
const get = (t: Rig, file = "got.md", title = "Notes", where = "Harbor") =>
  t.run("doc", "get", where, title, file);
const put = (t: Rig, text: string, title = "Notes", where = "Harbor", file = "put.md") =>
  t.run("doc", "put", where, title, t.file(file, text));
/** Changes the file that `get` saved, and sends that same file. */
const putBack = (t: Rig, text: string, title = "Notes") => put(t, text, title, "Harbor", "got.md");
const contents = (t: Rig) => t.world.documents.map((d) => d.content);
const read = (t: Rig, name: string) => readFileSync(join(t.cwd, name), "utf8");
type Fetched = { files: Record<string, { id: string; hash: string }> };
const fetched = (t: Rig) => t.state<Fetched>("fetched").files;

describe("doc put", () => {
  it("creates a document on a project, and a second put changes it", async () => {
    const t = rigged();
    const first = await put(t, "One\n");
    expect(first.out).toBe('OK "Notes" created (4 characters)\n');
    expect(t.world.documents).toMatchObject([
      { title: "Notes", content: "One\n", projectId: HARBOR, issueId: null },
    ]);
    const second = await put(t, "Two more\n");
    expect(second.out).toBe('OK "Notes" updated (9 characters)\n');
    expect(contents(t)).toEqual(["Two more\n"]);
    expect((await put(t, "Three\n")).out).toBe('OK "Notes" updated (6 characters)\n');
  });

  it.each(["ACME-14", uid(8, 14)])("creates a document on the issue %s", async (where) => {
    const t = rigged();
    expect((await put(t, "One\n", "Notes", where)).code).toBe(0);
    expect(t.world.documents).toMatchObject([{ issueId: uid(8, 14), projectId: null }]);
    expect((await put(t, "Two\n", "Notes", where)).code).toBe(0);
    expect(contents(t)).toEqual(["Two\n"]);
  });

  it("takes a title only as it is written", async () => {
    const t = rigged();
    add(t, 1);
    expect((await put(t, "One\n", "notes")).out).toBe('OK "notes" created (4 characters)\n');
    expect(contents(t)).toEqual(["Old text\n", "One\n"]);
  });

  it("refuses a document that was never fetched on this computer", async () => {
    const t = rigged();
    add(t, 1);
    const r = await put(t, "Mine\n");
    expect(r.out).toBe(
      'REFUSED "Notes" was not fetched into this file; run "doc get" into a new file, then change and put that file\n',
    );
    expect(contents(t)).toEqual(["Old text\n"]);
    expect(asked(t, UPDATE)).toEqual([]);
  });

  it("refuses a document that changed in Linear since it was fetched", async () => {
    const t = rigged();
    const document = add(t, 1);
    await get(t);
    document.content = "Somebody else\n";
    const r = await putBack(t, "Mine\n");
    expect(r.out).toBe(
      'REFUSED "Notes" changed in Linear since this file was fetched; run "doc get" into a new file and redo your change there\n',
    );
    expect(contents(t)).toEqual(["Somebody else\n"]);
    expect(asked(t, UPDATE)).toEqual([]);
  });

  it("refuses an empty file, which would leave the text as it is", async () => {
    const t = rigged();
    add(t, 1);
    await get(t);
    const r = await put(t, "");
    expect(r.out).toBe("REFUSED the file is empty: put.md\n");
    expect(t.writes()).toEqual([]);
    expect(asked(t, UPDATE)).toEqual([]);
  });

  it.each(["put", "get"])("refuses %s when two documents have the title", async (action) => {
    const t = rigged();
    add(t, 1);
    add(t, 2);
    const r = action === "put" ? await put(t, "Mine\n") : await get(t);
    expect(r.out).toBe(
      'REFUSED there are 2 documents titled "Notes" on Harbor; rename one in Linear\n',
    );
    expect(asked(t, UPDATE)).toEqual([]);
    expect(asked(t, CREATE)).toEqual([]);
  });

  it.each([
    ["timeout_after", "one request", 1],
    ["timeout_before", "a second request", 2],
  ] as const)("leaves one new document after %s, with %s", async (kind, _name, requests) => {
    const t = rigged();
    t.fake.fail({ operation: CREATE, kind });
    expect((await put(t, "Ours\n")).out).toBe('OK "Notes" created (5 characters)\n');
    expect(contents(t)).toEqual(["Ours\n"]);
    expect(asked(t, CREATE)).toHaveLength(requests);
    expect((await put(t, "Next\n")).code).toBe(0);
  });

  it("leaves our text once when the answer to an update is lost", async () => {
    const t = rigged();
    add(t, 1);
    await get(t);
    t.fake.fail({ operation: UPDATE, kind: "drop_after" });
    expect((await putBack(t, "Ours\n")).out).toBe('OK "Notes" updated (5 characters)\n');
    expect(contents(t)).toEqual(["Ours\n"]);
    expect(asked(t, UPDATE)).toHaveLength(1);
    expect((await putBack(t, "Next\n")).code).toBe(0);
  });

  it("keeps an update that cannot be sent, and rejects it when the text changed since", async () => {
    const t = rigged();
    const document = add(t, 1);
    await get(t);
    t.fake.fail({ operation: UPDATE, kind: "http_500", times: 2 });
    const r = await putBack(t, "Ours\n");
    expect(r.out).toMatch(/^OK "Notes" queued: Linear cannot be reached/);
    expect(queue(t)).toHaveLength(1);
    document.content = "Somebody else\n";
    const next = await get(t, "again.md");
    expect(next.err).toContain(
      'the document changed in Linear since this file was fetched; run "doc get" into a new file',
    );
    expect(rejected(t)).toMatchObject([{ op: "documentUpdate" }]);
    expect(queue(t)).toEqual([]);
    expect(contents(t)).toEqual(["Somebody else\n"]);
  });

  it("sends a kept update when the text is still the same, and records it", async () => {
    const t = rigged();
    add(t, 1);
    await get(t);
    t.fake.fail({ operation: UPDATE, kind: "http_500", times: 2 });
    await putBack(t, "Ours\n");
    expect((await putBack(t, "Next\n")).out).toBe('OK "Notes" updated (5 characters)\n');
    expect(contents(t)).toEqual(["Next\n"]);
  });

  it("rejects a kept new document when one of that title is there by then", async () => {
    const t = rigged();
    t.fake.fail({ operation: CREATE, kind: "http_500", times: 2 });
    expect((await put(t, "Ours\n")).out).toMatch(/queued/);
    add(t, 1);
    const next = await get(t);
    expect(next.err).toContain("a document of this title is there already");
    expect(t.world.documents).toHaveLength(1);
  });

  it("does not take a text for read that was changed before the lost create was found", async () => {
    const t = rigged();
    t.fake.fail({ operation: CREATE, kind: "timeout_after" });
    t.fake.before("WorkFindDocument", (w) => {
      const [made] = w.documents;
      if (made) made.content = "Somebody else\n";
    });
    expect((await put(t, "Ours\n")).code).toBe(0);
    // No text of ours came back, so nothing is recorded for the file.
    expect(existsSync(t.stateFile("fetched"))).toBe(false);
    expect((await put(t, "Mine\n")).out).toBe(
      'REFUSED "Notes" was not fetched into this file; run "doc get" into a new file, then change and put that file\n',
    );
    expect(contents(t)).toEqual(["Somebody else\n"]);
  });

  it("says when this key may not do that, and keeps nothing", async () => {
    const t = rigged();
    t.fake.fail({ operation: CREATE, kind: "forbidden" });
    const r = await put(t, "Ours\n");
    expect(r.out).toBe("FAILED this key may not do that: You do not have permission\n");
    expect(queue(t)).toEqual([]);
  });

  it("changes and queues nothing when Linear is down before it can look", async () => {
    const t = rigged();
    t.file("put.md", "Ours\n");
    const r = await t.away("doc", "put", "Harbor", "Notes", "put.md");
    expect(r.out).toMatch(/^FAILED nothing was queued or changed: /);
    expect(queue(t)).toEqual([]);
  });

  it.each([
    [["doc", "put", "Harbor", "Notes"], 2],
    [["doc", "copy", "Harbor", "Notes", "a.md"], 2],
    [["doc", "get", "Harbor", "Notes", "a.md", "b.md"], 2],
    [["doc", "put", "Harbor", "two\nlines", "a.md"], 2],
  ])("sends nothing for %j", async (args, code) => {
    const t = rigged();
    t.file("a.md", "Ours\n");
    const r = await t.run(...args);
    expect(r.code).toBe(code);
    expect(t.fake.requests).toEqual([]);
  });

  it.each([
    ["text shaped like a key", SHAPED],
    ["the key in use", KEY],
  ])("refuses a title that holds %s, and sends nothing", async (_name, key) => {
    const t = rigged();
    const r = await put(t, "Ours\n", `a ${key}`);
    expect(r.out).toBe("REFUSED the title holds a Linear key\n");
    expect(t.fake.requests).toEqual([]);
  });

  it.each([
    ["text shaped like a key", SHAPED],
    ["the key in use", KEY],
  ])("says to clean a document in Linear that holds %s", async (_name, key) => {
    const t = rigged();
    add(t, 1, { content: `token ${key} here` });
    await get(t);
    const r = await put(t, "Mine\n");
    expect(r.out).toBe(
      'REFUSED "Notes" holds a Linear key or text like one; remove it in Linear\n',
    );
    expect(contents(t)).toEqual([`token ${key} here`]);
  });

  it("records the text it stored under the lock", async () => {
    const t = rigged();
    const spy = vi.spyOn(stateModule, "rememberFetched");
    const locked: boolean[] = [];
    spy.mockImplementationOnce(() => {
      locked.push(existsSync(join(dirname(t.stateFile("fetched")), "fetched.lock")));
    });
    expect((await put(t, "One\n")).code).toBe(0);
    expect(locked).toEqual([true]);
  });
});

describe("doc get", () => {
  it("saves the text, says how long it is and records it under the lock", async () => {
    const t = rigged();
    const document = add(t, 1);
    const spy = vi.spyOn(stateModule, "rememberFetched");
    const locked: boolean[] = [];
    spy.mockImplementationOnce(() => {
      locked.push(existsSync(join(dirname(t.stateFile("fetched")), "fetched.lock")));
    });
    const r = await get(t);
    spy.mockRestore();
    expect(r.out).toBe('OK "Notes" saved to got.md (9 characters)\n');
    expect(read(t, "got.md")).toBe("Old text\n");
    expect(locked).toEqual([true]);
    await get(t, "more.md");
    expect(fetched(t)[join(realpathSync(t.cwd), "more.md")]).toEqual({
      id: document.id,
      hash: stateModule.textHash("Old text\n"),
    });
  });

  it("refuses a title that no document has", async () => {
    const t = rigged();
    add(t, 1, { projectId: uid(6, 2) });
    const r = await get(t);
    expect(r.out).toBe('REFUSED no document "Notes" on Harbor\n');
    expect(existsSync(join(t.cwd, "got.md"))).toBe(false);
  });

  it("names the project that is not there", async () => {
    const t = rigged();
    const r = await get(t, "got.md", "Notes", "Nowhere");
    expect(r.out).toMatch(/^FAILED no project "Nowhere"/);
  });

  it("makes no path from a title, whatever it holds", async () => {
    const t = rigged();
    const TITLE = "../../devflow-made-up-title";
    add(t, 1, { title: TITLE });
    expect((await get(t, "got.md", TITLE)).code).toBe(0);
    expect(read(t, "got.md")).toBe("Old text\n");
    expect(existsSync(join(t.cwd, TITLE))).toBe(false);
    expect(existsSync(join(t.cwd, `${TITLE}.md`))).toBe(false);
    expect((await putBack(t, "New\n", TITLE)).code).toBe(0);
  });

  it.each([
    ["a link", "linked.md", "is a link"],
    ["outside", "/devflow-made-up-nowhere.md", "outside the project"],
  ])("refuses a target that is %s, and records nothing", async (_name, file, why) => {
    const t = rigged();
    add(t, 1);
    symlinkSync(join(t.cwd, "other.md"), join(t.cwd, "linked.md"));
    const r = await get(t, file);
    expect(r.code).toBe(1);
    expect(r.out).toContain(why);
    expect(existsSync(join(t.cwd, "other.md"))).toBe(false);
    expect(existsSync(t.stateFile("fetched"))).toBe(false);
  });

  it("does not record a text that the file could not hold as it is", async () => {
    const t = rigged();
    add(t, 1, { content: `token ${SHAPED} here` });
    const r = await get(t);
    expect(r.code).toBe(0);
    expect(r.err).toContain("cannot replace the document");
    expect(read(t, "got.md")).toBe("token [key] here\n");
    expect(existsSync(t.stateFile("fetched"))).toBe(false);
    expect((await put(t, "Mine\n")).out).toMatch(/^REFUSED "Notes" holds a Linear key/);
  });
});

/** Sends the file that `get` saved, as it is now. */
const sendBack = (t: Rig) => t.run("doc", "put", "Harbor", "Notes", "got.md");

describe("the line end of a fetched document", () => {
  it("lets a line added after the file stand on its own, and sends no extra line end", async () => {
    const t = rigged();
    add(t, 1, { content: "Old text" });
    await get(t);
    appendFileSync(join(t.cwd, "got.md"), "New\n");
    expect((await sendBack(t)).out).toBe('OK "Notes" updated (12 characters)\n');
    expect(contents(t)).toEqual(["Old text\nNew"]);
  });

  it("takes off only one line end, so that added blank lines are kept", async () => {
    const t = rigged();
    add(t, 1, { content: "Old text" });
    await get(t);
    appendFileSync(join(t.cwd, "got.md"), "\n\n");
    expect((await sendBack(t)).code).toBe(0);
    expect(contents(t)).toEqual(["Old text\n\n"]);
  });

  it.each([
    ["no line end", "Old text", "Old text\n", 8],
    ["one line end", "Old text\n", "Old text\n", 9],
    ["two line ends", "Old text\n\n", "Old text\n\n", 10],
  ])("keeps a text with %s, byte for byte, when it is sent back", async (_name, ...row) => {
    const [live, file, count] = row;
    const t = rigged();
    add(t, 1, { content: live });
    const got = await get(t);
    expect(got.out).toBe(`OK "Notes" saved to got.md (${count} characters)\n`);
    expect(got.err).toBe("");
    expect(read(t, "got.md")).toBe(file);
    expect(fetched(t)[join(realpathSync(t.cwd), "got.md")]?.hash).toBe(stateModule.textHash(live));
    expect((await sendBack(t)).out).toBe(`OK "Notes" updated (${count} characters)\n`);
    expect(contents(t)).toEqual([live]);
  });

  it("saves an empty text as an empty file", async () => {
    const t = rigged();
    add(t, 1, { content: "" });
    const got = await get(t);
    expect(got.err).toBe("");
    expect(read(t, "got.md")).toBe("");
    expect(fetched(t)[join(realpathSync(t.cwd), "got.md")]?.hash).toBe(stateModule.textHash(""));
  });

  it("keeps the line end of a file that replaces an empty text", async () => {
    const t = rigged();
    add(t, 1, { content: "" });
    await get(t);
    appendFileSync(join(t.cwd, "got.md"), "New\n");
    expect((await sendBack(t)).code).toBe(0);
    expect(contents(t)).toEqual(["New\n"]);
  });

  it("still refuses the fetched file when the text changed in Linear", async () => {
    const t = rigged();
    const document = add(t, 1, { content: "Old text" });
    await get(t);
    document.content = "Old text\n";
    expect((await sendBack(t)).out).toMatch(/^REFUSED "Notes" changed in Linear/);
    expect(contents(t)).toEqual(["Old text\n"]);
    expect(asked(t, UPDATE)).toEqual([]);
  });
});
