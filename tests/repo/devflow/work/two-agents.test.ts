// Two agents, A and B, on one computer: they share a home, so one state folder. Every case checks
// what each was answered and the text that is left in Linear.
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import * as stateModule from "../../../../scripts/devflow/core/state.ts";
import { ACME_CONFIG, makeProject, runCli, uid, type World } from "../fake/index.ts";
import type { Rig, Run } from "../write/helpers.ts";
import { asked, queue, rejected, withRig } from "./helpers.ts";

const rigged = withRig();

const HARBOR = uid(6, 1);
const OLD = "Old text\n";

function addDocument(t: Rig, n = 1, title = "Notes"): World["documents"][number] {
  const made = {
    id: uid(10, n),
    title,
    content: OLD,
    projectId: HARBOR as string | null,
    issueId: null as string | null,
    creatorId: uid(2, 1),
    createdAt: "2026-01-05T09:00:00.000Z",
    updatedAt: "2026-01-05T09:00:00.000Z",
    archivedAt: null,
  };
  t.world.documents.push(made);
  return made;
}

/** One agent: a checkout, and the commands run in it with the home both agents share. */
function agent(t: Rig, cwd: string) {
  const run = (...args: string[]): Promise<Run> =>
    runCli(main, ["linear", ...args], { fake: t.fake, cwd, home: t.home, env: t.env });
  const read = (file: string) => readFileSync(resolve(cwd, file), "utf8");
  const write = (file: string, text: string) => writeFileSync(resolve(cwd, file), text);
  return {
    cwd,
    run,
    read,
    write,
    get: (file: string, title = "Notes") => run("doc", "get", "Harbor", title, file),
    put: (file: string, title = "Notes") => run("doc", "put", "Harbor", title, file),
    /** `show ID body`, and the file it names. */
    async show(id = "ACME-14") {
      const done = await run("show", id, "body");
      expect(done.code, `${done.out}${done.err}`).toBe(0);
      return /^full text: (.+)$/m.exec(done.out)?.[1] as string;
    },
    send: (file: string, id = "ACME-14") => run("set", id, `body=${file}`),
  };
}

const LAYOUTS = ["one checkout", "two checkouts"] as const;

/** A and B, and the file name each uses for a document. */
function pair(t: Rig, layout: (typeof LAYOUTS)[number]) {
  const a = agent(t, t.cwd);
  if (layout === "one checkout") return { a, b: agent(t, t.cwd), aFile: "a.md", bFile: "b.md" };
  const other = makeProject({ config: ACME_CONFIG }).cwd;
  return { a, b: agent(t, other), aFile: "plan.md", bFile: "plan.md" };
}

const PUT_CHANGED =
  'REFUSED "Notes" changed in Linear since this file was fetched; run "doc get" into a new file and redo your change there\n';
const BODY_CHANGED =
  'REFUSED the description changed in Linear since this file was fetched; run "show ACME-14 body" again and redo your change in the new file\n';

describe.each(LAYOUTS)("two agents in %s", (layout) => {
  it("refuses A's doc put after B fetched and put the document", async () => {
    const t = rigged();
    const document = addDocument(t);
    const { a, b, aFile, bFile } = pair(t, layout);
    expect((await a.get(aFile)).code).toBe(0);
    expect((await b.get(bFile)).code).toBe(0);
    b.write(bFile, "Text of B\n");
    expect((await b.put(bFile)).out).toBe('OK "Notes" updated (10 characters)\n');
    a.write(aFile, "Text of A\n");
    expect((await a.put(aFile)).out).toBe(PUT_CHANGED);
    expect(document.content).toBe("Text of B\n");
  });

  it("refuses A's doc put after an edit in Linear that B only fetched", async () => {
    const t = rigged();
    const document = addDocument(t);
    const { a, b, aFile, bFile } = pair(t, layout);
    expect((await a.get(aFile)).code).toBe(0);
    document.content = "Edited by hand\n";
    expect((await b.get(bFile)).code).toBe(0);
    a.write(aFile, "Text of A\n");
    expect((await a.put(aFile)).out).toBe(PUT_CHANGED);
    expect(document.content).toBe("Edited by hand\n");
  });

  it("refuses A's body= after both ran show body and B replaced the description", async () => {
    const t = rigged();
    t.issue(14).description = OLD;
    const { a, b } = pair(t, layout);
    const mine = await a.show();
    const theirs = await b.show();
    expect(mine).not.toBe(theirs);
    b.write(theirs, "Text of B\n");
    expect((await b.send(theirs)).out).toBe("OK ACME-14 description replaced\n");
    a.write(mine, "Text of A\n");
    expect((await a.send(mine)).out).toBe(BODY_CHANGED);
    expect(t.issue(14).description).toBe("Text of B\n");
  });
});

const UPDATE_DOC = "WorkDocumentUpdate";
const UPDATE_ISSUE = "WriteIssueUpdate";
const NOT_FETCHED_BODY =
  'REFUSED run "show ACME-14 body" first, then change and send the file it names\n';
const NOT_FETCHED_DOC =
  'REFUSED "Notes" was not fetched into this file; run "doc get" into a new file, then change and put that file\n';
const PUT_OK = 'OK "Notes" updated (10 characters)\n';
const BODY_OK = "OK ACME-14 description replaced\n";

type Fetched = { files: Record<string, { id: string; hash: string }> };
const records = (t: Rig) => t.state<Fetched>("fetched").files;
const recordOf = (t: Rig, cwd: string, file: string) =>
  records(t)[realpathSync(resolve(cwd, file))];
const hash = stateModule.textHash;

/** One agent with the document and the description fetched: `a.md` and the file `show` names. */
async function fetchedBoth(t: Rig) {
  const document = addDocument(t);
  t.issue(14).description = OLD;
  const a = agent(t, t.cwd);
  expect((await a.get("a.md")).code).toBe(0);
  return { a, document, body: await a.show() };
}

describe("two agents and one file name", () => {
  it("refuses B's doc get into A's file, which keeps A's edits and A's record", async () => {
    const t = rigged();
    const document = addDocument(t);
    const a = agent(t, t.cwd);
    const b = agent(t, t.cwd);
    await a.get("plan.md");
    a.write("plan.md", "Text of A\n");
    const before = recordOf(t, a.cwd, "plan.md");
    document.content = "Edited by hand\n";
    const theirs = await b.get("plan.md");
    expect(theirs.out).toBe("REFUSED the file is there already; give a new name: plan.md\n");
    expect(a.read("plan.md")).toBe("Text of A\n");
    expect(recordOf(t, a.cwd, "plan.md")).toEqual(before);
    expect((await a.put("plan.md")).out).toBe(PUT_CHANGED);
    expect(document.content).toBe("Edited by hand\n");
  });

  it("lets one of two doc get processes take a new name, and records the text of that one", async () => {
    const t = rigged();
    const first = addDocument(t, 1, "Notes");
    const second = addDocument(t, 2, "Plans");
    second.content = "The other text\n";
    const runs = await Promise.all(
      ["Notes", "Plans"].map((title) => t.child("doc", "get", "Harbor", title, "one.md").done),
    );
    expect(runs.map((r) => r.code).sort()).toEqual([0, 1]);
    expect(runs.find((r) => r.code === 1)?.out).toBe(
      "REFUSED the file is there already; give a new name: one.md\n",
    );
    const won = runs[0]?.code === 0 ? first : second;
    expect(readFileSync(join(t.cwd, "one.md"), "utf8")).toBe(won.content);
    expect(recordOf(t, t.cwd, "one.md")).toEqual({ id: won.id, hash: hash(won.content) });
  });

  it("refuses A's body= after an edit in Linear that B only showed", async () => {
    const t = rigged();
    t.issue(14).description = OLD;
    const a = agent(t, t.cwd);
    const mine = await a.show();
    t.issue(14).description = "Edited by hand\n";
    await agent(t, t.cwd).show();
    a.write(mine, "Text of A\n");
    expect((await a.send(mine)).out).toBe(BODY_CHANGED);
    expect(t.issue(14).description).toBe("Edited by hand\n");
  });
});

describe("one agent and its own file", () => {
  it.each([[[]], [["assignee=me"]]])(
    "replaces a description twice from one file (%j)",
    async (extra) => {
      const t = rigged();
      t.issue(14).description = OLD;
      const a = agent(t, t.cwd);
      const file = await a.show();
      for (const text of ["First\n", "Second\n"]) {
        a.write(file, text);
        const done = await a.run("set", "ACME-14", `body=${file}`, ...extra);
        expect(done.code, done.out).toBe(0);
        expect(t.issue(14).description).toBe(text);
      }
    },
  );

  it("replaces a document twice from one file, fetched or made by it", async () => {
    const t = rigged();
    const a = agent(t, t.cwd);
    a.write("made.md", "Made\n");
    expect((await a.put("made.md")).out).toBe('OK "Notes" created (5 characters)\n');
    for (const text of ["Second\n", "Third\n"]) {
      a.write("made.md", text);
      expect((await a.put("made.md")).code).toBe(0);
    }
    expect((await a.get("got.md")).code).toBe(0);
    for (const text of ["Fourth\n", "Fifth\n"]) {
      a.write("got.md", text);
      expect((await a.put("got.md")).code).toBe(0);
    }
    expect(t.world.documents.map((d) => d.content)).toEqual(["Fifth\n"]);
  });

  it("works again, after a refusal, from a text fetched into a new file", async () => {
    const t = rigged();
    const { a, document, body } = await fetchedBoth(t);
    document.content = "Edited by hand\n";
    t.issue(14).description = "Edited by hand\n";
    a.write("a.md", "Text of A\n");
    a.write(body, "Text of A\n");
    expect((await a.put("a.md")).out).toBe(PUT_CHANGED);
    expect((await a.send(body)).out).toBe(BODY_CHANGED);
    await a.get("again.md");
    a.write("again.md", "Redone it\n");
    expect((await a.put("again.md")).out).toBe(PUT_OK);
    const again = await a.show();
    a.write(again, "Redone it\n");
    expect((await a.send(again)).out).toBe(BODY_OK);
    expect([document.content, t.issue(14).description]).toEqual(["Redone it\n", "Redone it\n"]);
  });
});

describe("which file counts", () => {
  it("refuses a copy of the fetched file, and accepts a link to it", async () => {
    const t = rigged();
    const { a, document, body } = await fetchedBoth(t);
    mkdirSync(join(t.cwd, "other"));
    copyFileSync(join(t.cwd, "a.md"), join(t.cwd, "other/a.md"));
    copyFileSync(body, join(dirname(body), "copy.md"));
    expect((await a.put("other/a.md")).out).toBe(NOT_FETCHED_DOC);
    expect((await a.send(join(dirname(body), "copy.md"))).out).toBe(NOT_FETCHED_BODY);
    expect([document.content, t.issue(14).description]).toEqual([OLD, OLD]);
    symlinkSync(join(t.cwd, "a.md"), join(t.cwd, "link.md"));
    symlinkSync(body, join(t.cwd, "body-link.md"));
    a.write("a.md", "Through it\n");
    a.write(body, "Through it\n");
    expect((await a.put("link.md")).code).toBe(0);
    expect((await a.send("body-link.md")).code).toBe(0);
    expect([document.content, t.issue(14).description]).toEqual(["Through it\n", "Through it\n"]);
  });

  it("refuses a file fetched for another document or issue, also with the same text", async () => {
    const t = rigged();
    const { a, body } = await fetchedBoth(t);
    const other = addDocument(t, 2, "Plans");
    t.issue(13).description = OLD;
    expect((await a.put("a.md", "Plans")).out).toBe(NOT_FETCHED_DOC.replace("Notes", "Plans"));
    expect((await a.send(body, "ACME-13")).out).toBe(NOT_FETCHED_BODY.replace("14", "13"));
    expect([other.content, t.issue(13).description]).toEqual([OLD, OLD]);
    expect(t.writes()).toEqual([]);
    expect(asked(t, UPDATE_DOC)).toEqual([]);
  });

  it("keeps each refusal of doc put whole with a very long title", async () => {
    const t = rigged();
    const title = "A very long made-up title ".repeat(8).slice(0, 200);
    const document = addDocument(t, 1, title);
    const a = agent(t, t.cwd);
    a.write("mine.md", "Mine\n");
    const none = await a.put("mine.md", title);
    await a.get("got.md", title);
    document.content = "Edited by hand\n";
    const changed = await a.put("got.md", title);
    expect(none.out).toMatch(/change and put that file\n$/);
    expect(changed.out).toMatch(/redo your change there\n$/);
    for (const r of [none, changed]) expect(r.out.trimEnd().length).toBeLessThanOrEqual(200);
  });
});

/** The write is asked for and cannot be sent: both attempts fail, so it waits. */
async function queued(t: Rig, operation: string, send: () => Promise<Run>): Promise<void> {
  t.fake.fail({ operation, kind: "http_500", times: 2 });
  expect((await send()).out).toContain("queued: Linear cannot be reached");
}

const KINDS = [
  {
    name: "doc put",
    operation: UPDATE_DOC,
    look: "WriteReadDocument",
    ok: PUT_OK,
    refused: PUT_CHANGED,
    why: 'the document changed in Linear since this file was fetched; run "doc get" into a new file and redo your change there',
    add: (t: Rig) => void addDocument(t),
    fetch: async (b: ReturnType<typeof agent>, file: string) => {
      expect((await b.get(file)).code).toBe(0);
      return file;
    },
    send: (b: ReturnType<typeof agent>, file: string) => b.put(file),
    live: (t: Rig) => t.world.documents[0]?.content,
    edit: (t: Rig, text: string) =>
      void Object.assign(t.world.documents[0] ?? {}, { content: text }),
  },
  {
    name: "body=",
    operation: UPDATE_ISSUE,
    look: "WriteReadIssue",
    ok: BODY_OK,
    refused: BODY_CHANGED,
    why: 'the description changed in Linear since this file was fetched; run "show ACME-14 body" again and redo your change in the new file',
    add: (t: Rig) => void Object.assign(t.issue(14), { description: OLD }),
    fetch: (b: ReturnType<typeof agent>, _file: string) => b.show(),
    send: (b: ReturnType<typeof agent>, file: string) => b.send(file),
    live: (t: Rig) => t.issue(14).description,
    edit: (t: Rig, text: string) => void Object.assign(t.issue(14), { description: text }),
  },
];

describe.each(KINDS)("a waiting $name", (kind) => {
  async function start(t: Rig) {
    kind.add(t);
    const a = agent(t, t.cwd);
    const b = agent(t, t.cwd);
    const mine = await kind.fetch(a, "a.md");
    a.write(mine, "Text of A\n");
    await queued(t, kind.operation, () => kind.send(a, mine));
    return { a, b, mine };
  }

  /** B fetches while A's write still waits: the look before it is sent fails this once. */
  async function fetchMeanwhile(t: Rig, b: ReturnType<typeof agent>) {
    t.fake.fail({ operation: kind.look, kind: "http_500" });
    const file = await kind.fetch(b, "b.md");
    expect(queue(t)).toHaveLength(1);
    return file;
  }

  it("is rejected when the text changed before it is sent, also when B read it since", async () => {
    const t = rigged();
    const { b } = await start(t);
    kind.edit(t, "Edited by hand\n");
    await fetchMeanwhile(t, b);
    await b.run("board");
    expect(rejected(t).map((r) => r.why)).toEqual([kind.why]);
    expect(queue(t)).toEqual([]);
    expect(kind.live(t)).toBe("Edited by hand\n");
  });

  it("is sent and recorded for A's file when the text is unchanged, not for B's", async () => {
    const t = rigged();
    const { a, b, mine } = await start(t);
    const theirs = await fetchMeanwhile(t, b);
    await b.run("board");
    expect(queue(t)).toEqual([]);
    expect(kind.live(t)).toBe("Text of A\n");
    b.write(theirs, "Text of B\n");
    expect((await kind.send(b, theirs)).out).toBe(kind.refused);
    a.write(mine, "A's again\n");
    expect((await kind.send(a, mine)).out).toBe(kind.ok);
    expect(kind.live(t)).toBe("A's again\n");
  });

  it.each([
    ["sent", OLD, "Text of A\n", 0],
    ["rejected", "Edited by hand\n", "Edited by hand\n", 1],
  ])("that names no file is still checked, %s, and records nothing", async (...row) => {
    const [_outcome, live, after, refused] = row;
    const t = rigged();
    const { b } = await start(t);
    // As an entry was kept before the file was part of it.
    const entries = t.state<{ base: { file?: string } }[]>("queue");
    for (const entry of entries) delete entry.base.file;
    writeFileSync(t.stateFile("queue"), JSON.stringify(entries));
    const before = readFileSync(t.stateFile("fetched"), "utf8");
    kind.edit(t, live);
    await b.run("board");
    expect(kind.live(t)).toBe(after);
    expect(rejected(t)).toHaveLength(refused);
    expect(queue(t)).toEqual([]);
    expect(readFileSync(t.stateFile("fetched"), "utf8")).toBe(before);
  });
});

describe("the state file", () => {
  it.each([
    ["the older form", "older"],
    ["an array", "[1]"],
    ["null", "null"],
    ["a number", "7"],
    ["a record of another shape", "inner"],
  ])("holding %s refuses both replacements until the next fetch", async (_name, content) => {
    const t = rigged();
    const { a, document, body } = await fetchedBoth(t);
    const older = JSON.stringify({ [document.id]: hash(OLD), [t.issue(14).id]: hash(OLD) });
    const inner = JSON.stringify({ version: 2, files: { [body]: 5, [join(t.cwd, "a.md")]: [] } });
    writeFileSync(t.stateFile("fetched"), { older, inner }[content] ?? content);
    a.write("a.md", "Text of A\n");
    a.write(body, "Text of A\n");
    expect((await a.put("a.md")).out).toBe(NOT_FETCHED_DOC);
    expect((await a.send(body)).out).toBe(NOT_FETCHED_BODY);
    expect([document.content, t.issue(14).description]).toEqual([OLD, OLD]);
    await a.get("new.md");
    a.write("new.md", "Text of A\n");
    expect((await a.put("new.md")).out).toBe(PUT_OK);
    const again = await a.show();
    a.write(again, "Text of A\n");
    expect((await a.send(again)).out).toBe(BODY_OK);
    expect(t.state<{ version: number }>("fetched").version).toBe(2);
  });

  it("that is not JSON fails both replacements before anything is sent", async () => {
    const t = rigged();
    const { a, body } = await fetchedBoth(t);
    writeFileSync(t.stateFile("fetched"), "not json");
    for (const r of [await a.put("a.md"), await a.send(body), await a.get("new.md")]) {
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/^FAILED the state file fetched.json is damaged; remove it from /);
    }
    expect(t.writes()).toEqual([]);
    expect(asked(t, UPDATE_DOC)).toEqual([]);
  });
});

describe("a record that cannot be written after the write", () => {
  const failOnce = () =>
    vi.spyOn(stateModule, "rememberFetched").mockImplementationOnce(() => {
      throw new TypeError("made-up fault");
    });
  const NOTE =
    "note: stored, but not recorded; fetch into a new file before you change it: made-up fault\n";

  it.each(KINDS)("leaves $name answered OK, with a note", async (kind) => {
    const t = rigged();
    kind.add(t);
    const a = agent(t, t.cwd);
    const file = await kind.fetch(a, "a.md");
    a.write(file, "Text of A\n");
    failOnce();
    const done = await kind.send(a, file);
    expect(done).toEqual({ code: 0, out: kind.ok, err: NOTE });
    expect(kind.live(t)).toBe("Text of A\n");
    a.write(file, "A's again\n");
    expect((await kind.send(a, file)).out).toBe(kind.refused);
    expect(kind.live(t)).toBe("Text of A\n");
  });

  it("does not hold up the entries after it in a flush", async () => {
    const t = rigged();
    addDocument(t);
    const a = agent(t, t.cwd);
    await a.get("a.md");
    a.write("a.md", "Text of A\n");
    await queued(t, UPDATE_DOC, () => a.put("a.md"));
    // The next command cannot send the first either, so its own write joins the queue behind it.
    t.fake.fail({ operation: UPDATE_DOC, kind: "http_500", times: 2 });
    a.write("note.md", "A made-up note");
    expect((await a.run("comment", "ACME-14", "note.md")).out).toContain("queued");
    expect(queue(t)).toHaveLength(2);
    failOnce();
    const flush = await a.run("board").catch((e: Error) => e);
    expect(flush).not.toBeInstanceOf(Error);
    expect((flush as Run).err).toContain(NOTE);
    expect((flush as Run).err).toContain("sent 2 waiting changes");
    expect(queue(t)).toEqual([]);
  });
});
