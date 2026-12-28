// A text that was refused because Linear holds a newer one is refused again when it is copied
// over the newly fetched file.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as stateModule from "../../../../scripts/devflow/core/state.ts";
import { uid } from "../fake/index.ts";
import { mode, type Rig, SHAPED } from "../write/helpers.ts";
import { asked, intercept, list, queue, rejected, withRig } from "./helpers.ts";

const rigged = withRig();

const OLD = "Old text\n";
const NEWER = "Edited by hand\n";
const MINE = "Text of A with PRIVATE-WORDS\n";
const AGAIN =
  "REFUSED this is the text that was refused before, without the newer text in Linear; redo your change in the file you fetched last\n";
const hash = stateModule.textHash;

type Refused = { id: string; hash: string; from: string };
const refused = (t: Rig) => t.state<Refused[]>("refused");

let fetches = 0;

const KINDS = [
  {
    name: "body=",
    write: "WriteIssueUpdate",
    answer: { issueUpdate: { success: false, issue: null } },
    id: (t: Rig) => t.issue(14).id,
    add: (t: Rig) => void Object.assign(t.issue(14), { description: OLD }),
    /** A new file with the text as Linear has it now. */
    fetch: async (t: Rig): Promise<string> => {
      const r = await t.run("show", "ACME-14", "body");
      return /^full text: (.+)$/m.exec(r.out)?.[1] as string;
    },
    send: (t: Rig, file: string) => t.run("set", "ACME-14", `body=${file}`),
    live: (t: Rig) => t.issue(14).description,
    edit: (t: Rig, text: string) => void Object.assign(t.issue(14), { description: text }),
  },
  {
    name: "doc put",
    write: "WorkDocumentUpdate",
    answer: { documentUpdate: { success: false, document: null } },
    id: (t: Rig) => t.world.documents[0]?.id as string,
    add: (t: Rig) =>
      void t.world.documents.push({
        id: uid(10, 1),
        title: "Notes",
        content: OLD,
        projectId: uid(6, 1),
        issueId: null,
        creatorId: uid(2, 1),
        createdAt: "2026-01-05T09:00:00.000Z",
        updatedAt: "2026-01-05T09:00:00.000Z",
        archivedAt: null,
      }),
    fetch: async (t: Rig): Promise<string> => {
      const file = `fetched-${++fetches}.md`;
      expect((await t.run("doc", "get", "Harbor", "Notes", file)).code).toBe(0);
      return file;
    },
    send: (t: Rig, file: string) => t.run("doc", "put", "Harbor", "Notes", file),
    live: (t: Rig) => t.world.documents[0]?.content,
    edit: (t: Rig, text: string) =>
      void Object.assign(t.world.documents[0] ?? {}, { content: text }),
  },
];

const write = (t: Rig, file: string, text: string) => writeFileSync(resolve(t.cwd, file), text);

/** Changes the world right after the first answer to `operation` has been given. */
function afterFirst(operation: string, change: () => void): void {
  const real = globalThis.fetch;
  let done = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const response = await real(input, init);
    if (!done && JSON.parse(String(init?.body)).operationName === operation) {
      done = true;
      change();
    }
    return response;
  });
}

describe.each(KINDS)("a refused text, $name", (kind) => {
  /** A fetched, somebody edited, A's text was refused. */
  async function refusedOnce(t: Rig, text = MINE) {
    kind.add(t);
    const file = await kind.fetch(t);
    kind.edit(t, NEWER);
    write(t, file, text);
    const r = await kind.send(t, file);
    expect(r.out).toMatch(/^REFUSED .*changed in Linear/);
    return file;
  }

  it("is refused again from the newly fetched file, and Linear keeps the newer text", async () => {
    const t = rigged();
    const old = await refusedOnce(t);
    const fresh = await kind.fetch(t);
    write(t, fresh, readFileSync(resolve(t.cwd, old), "utf8"));
    const r = await kind.send(t, fresh);
    expect(r.out).toBe(AGAIN);
    expect(r.code).toBe(1);
    expect(kind.live(t)).toBe(NEWER);
    expect(asked(t, kind.write)).toEqual([]);
  });

  it("is refused again with other white space at its ends", async () => {
    const t = rigged();
    await refusedOnce(t, "\n\nText of A\n\n");
    const fresh = await kind.fetch(t);
    write(t, fresh, "Text of A");
    expect((await kind.send(t, fresh)).out).toBe(AGAIN);
    expect(kind.live(t)).toBe(NEWER);
  });

  it("is OK when the change was redone in the new file", async () => {
    const t = rigged();
    await refusedOnce(t);
    const fresh = await kind.fetch(t);
    write(t, fresh, `${NEWER}${MINE}`);
    expect((await kind.send(t, fresh)).code).toBe(0);
    expect(kind.live(t)).toBe(`${NEWER}${MINE}`);
  });

  it("is OK when the other edit was undone in Linear in between", async () => {
    const t = rigged();
    await refusedOnce(t);
    kind.edit(t, OLD);
    const fresh = await kind.fetch(t);
    write(t, fresh, MINE);
    expect((await kind.send(t, fresh)).code).toBe(0);
    expect(kind.live(t)).toBe(MINE);
  });

  it("is remembered as hashes only, in a private file without the text", async () => {
    const t = rigged();
    await refusedOnce(t);
    expect(refused(t)).toEqual([{ id: kind.id(t), hash: hash(MINE.trim()), from: hash(OLD) }]);
    expect(mode(t.stateFile("refused"))).toBe(0o600);
    expect(mode(dirname(t.stateFile("refused")))).toBe(0o700);
    expect(readFileSync(t.stateFile("refused"), "utf8")).not.toMatch(/PRIVATE|Text of/);
  });

  it("is remembered when the change is refused as it is sent", async () => {
    const t = rigged();
    kind.add(t);
    const file = await kind.fetch(t);
    write(t, file, MINE);
    // Edited after the look that compares the file, before the look just before the change.
    const first = kind.name === "body=" ? "WriteReadIssue" : "WorkDocuments";
    afterFirst(first, () => kind.edit(t, NEWER));
    expect((await kind.send(t, file)).out).toMatch(/^REFUSED .*changed in Linear/);
    expect(refused(t)).toEqual([{ id: kind.id(t), hash: hash(MINE.trim()), from: hash(OLD) }]);
    const fresh = await kind.fetch(t);
    write(t, fresh, MINE);
    expect((await kind.send(t, fresh)).out).toBe(AGAIN);
    expect(kind.live(t)).toBe(NEWER);
  });

  it("is not remembered when Linear refuses it for another reason, so it may be sent later", async () => {
    const t = rigged();
    kind.add(t);
    const file = await kind.fetch(t);
    write(t, file, MINE);
    intercept(kind.write, () => Response.json({ data: kind.answer }));
    expect((await kind.send(t, file)).out).toContain("Linear did not do it");
    vi.restoreAllMocks();
    expect(refused(t)).toEqual([]);
    kind.edit(t, NEWER);
    const fresh = await kind.fetch(t);
    write(t, fresh, MINE);
    expect((await kind.send(t, fresh)).code).toBe(0);
    expect(kind.live(t)).toBe(MINE);
  });

  it("is remembered when a waiting change is refused as it is sent later", async () => {
    const t = rigged();
    kind.add(t);
    const file = await kind.fetch(t);
    write(t, file, MINE);
    t.fake.fail({ operation: kind.write, kind: "http_500", times: 2 });
    expect((await kind.send(t, file)).out).toContain("queued");
    expect(refused(t)).toEqual([]);
    kind.edit(t, NEWER);
    await list(t, "board");
    expect(queue(t)).toEqual([]);
    expect(rejected(t)).toHaveLength(1);
    expect(refused(t)).toEqual([{ id: kind.id(t), hash: hash(MINE.trim()), from: hash(OLD) }]);
    const fresh = await kind.fetch(t);
    write(t, fresh, MINE);
    expect((await kind.send(t, fresh)).out).toBe(AGAIN);
    expect(kind.live(t)).toBe(NEWER);
  });

  it("is still refused as changed when it cannot be remembered, with a note", async () => {
    const t = rigged();
    kind.add(t);
    const file = await kind.fetch(t);
    kind.edit(t, NEWER);
    write(t, file, MINE);
    // A folder where the file should be: it can be neither read nor replaced.
    mkdirSync(join(dirname(t.stateFile("refused")), "refused.json"));
    const r = await kind.send(t, file);
    expect(r.out).toMatch(/^REFUSED .*changed in Linear/);
    expect(r.err).toMatch(/^note: the refused text was not remembered: /m);
    expect(r.err).not.toContain("PRIVATE");
  });
});

describe("a refused text, the less usual cases", () => {
  const [body] = KINDS as [(typeof KINDS)[number]];

  it("is another issue's own business: the same text is OK there", async () => {
    const t = rigged();
    body.add(t);
    // Made from another text than the refused one, so only the issue id keeps it apart.
    t.issue(13).description = "Another old text\n";
    const file = await body.fetch(t);
    body.edit(t, NEWER);
    write(t, file, MINE);
    expect((await body.send(t, file)).code).toBe(1);
    const r = await t.run("show", "ACME-13", "body");
    const other = /^full text: (.+)$/m.exec(r.out)?.[1] as string;
    write(t, other, MINE);
    expect((await t.run("set", "ACME-13", `body=${other}`)).code).toBe(0);
    expect(t.issue(13).description).toBe(MINE);
  });

  it("keeps the last 100, the newest last, and holds one of each only once", async () => {
    const t = rigged();
    const state = stateModule.createState(dirname(t.stateFile("refused")));
    for (let n = 0; n < 105; n++) stateModule.rememberRefused(state, `id-${n}`, `text ${n}`, "f");
    stateModule.rememberRefused(state, "id-50", "text 50", "f");
    const all = refused(t);
    expect(all).toHaveLength(100);
    expect(all[0]?.id).toBe("id-5");
    expect(all.at(-1)?.id).toBe("id-50");
    expect(all.filter((r) => r.id === "id-50")).toHaveLength(1);
  });

  it.each([["{}"], ["null"], ['[null,7,{"id":1}]']])(
    "reads a state file holding %s as nothing refused",
    async (content) => {
      const t = rigged();
      body.add(t);
      const file = await body.fetch(t);
      writeFileSync(t.stateFile("refused"), content);
      write(t, file, MINE);
      expect((await body.send(t, file)).code).toBe(0);
    },
  );

  it("is written under the lock fetched", async () => {
    const t = rigged();
    body.add(t);
    const file = await body.fetch(t);
    body.edit(t, NEWER);
    write(t, file, MINE);
    const real = stateModule.rememberRefused;
    const held: boolean[] = [];
    const lock = join(dirname(t.stateFile("refused")), "fetched.lock");
    vi.spyOn(stateModule, "rememberRefused").mockImplementationOnce((...args) => {
      held.push(existsSync(lock));
      real(...args);
    });
    expect((await body.send(t, file)).code).toBe(1);
    expect(held).toEqual([true]);
  });

  it("is not remembered for a file that was never fetched, or a section", async () => {
    const t = rigged();
    body.add(t);
    write(t, "mine.md", MINE);
    expect((await body.send(t, "mine.md")).out).toMatch(/^REFUSED run "show/);
    write(t, "part.md", "## Plan\nmade up\n");
    afterFirst("WriteReadIssue", () => body.edit(t, NEWER));
    expect((await t.run("set", "ACME-14", "section=part.md")).out).toMatch(
      /^REFUSED the description changed in Linear/,
    );
    expect(refused(t)).toEqual([]);
  });

  it("is not remembered when it holds a key: it is refused before anything is recorded", async () => {
    const t = rigged();
    body.add(t);
    const file = await body.fetch(t);
    body.edit(t, NEWER);
    write(t, file, `${SHAPED}\n`);
    expect((await body.send(t, file)).out).toMatch(/^REFUSED .*holds a Linear key/);
    expect(existsSync(t.stateFile("refused"))).toBe(false);
  });
});
