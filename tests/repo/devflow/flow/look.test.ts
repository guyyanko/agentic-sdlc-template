import { chmodSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, DEMO, KEY, put, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 120_000 });
afterEach(cleanup);

const OPEN = `${DEMO} is open in this checkout; resume it, or use its own session: claude --worktree <name>`;
const NO_PR = "a request then ends without a pull request";
const lines = (text: string) => text.split("\n").slice(0, -1);

describe("look without an id", () => {
  it("says in a few lines that a request can start, without Linear", async () => {
    const s = await sandbox();
    s.writeRequest("20260101-first");
    const run = await s.run(["look"]);
    expect(run).toMatchObject({ code: 0, err: "" });
    expect(lines(run.out)).toEqual([
      "branch: main, clean",
      "open requests: 20260101-first",
      "origin: yes",
      "gh: signed in",
      "OK look you can start here",
    ]);
  });

  it("changes nothing in the checkout, not even the index", async () => {
    const s = await sandbox();
    const head = await s.git("rev-parse", "HEAD");
    // The file is as before, its time is not: a plain `git status` would now write the index.
    const then = new Date("2020-01-01T00:00:00.000Z");
    utimesSync(join(s.cwd, ".gitignore"), then, then);
    const index = () => readFileSync(join(s.cwd, ".git/index")).toString("hex");
    const before = index();
    await s.run(["look"]);
    expect(index()).toBe(before);
    await s.git("status", "--porcelain");
    expect(index()).not.toBe(before);
    expect([await s.git("rev-parse", "HEAD"), await s.git("status", "--porcelain")]).toEqual([
      head,
      "",
    ]);
  });

  it("opens no key file when it refuses in a project without Linear", async () => {
    const s = await sandbox();
    // The word of a key file that was opened would be hidden in the answer.
    put(s.home, { ".config/devflow/linear.key": "uncommitted\n" });
    put(s.cwd, { "new.txt": "x\n" });
    const run = await s.run(["look"]);
    expect(lines(run.out).at(-1)).toBe("REFUSED look: there is uncommitted work");
    expect(lines(run.err)).toEqual(["there is uncommitted work"]);
  });

  it("hides the word of the key file when it refuses after it ran check", async () => {
    const s = await sandbox({ linear: true });
    // Others can read the file, so check refuses it and never takes it as its key.
    put(s.home, { ".config/devflow/linear.key": "uncommitted\n" });
    chmodSync(join(s.home, ".config/devflow/linear.key"), 0o644);
    put(s.cwd, { "new.txt": "x\n" });
    const run = await s.run(["look"], { env: { DEVFLOW_LINEAR_KEY: "" } });
    expect(lines(run.out).at(-1)).toBe("REFUSED look: there is [key] work");
  });

  it("adds the line that check answers, with Linear", async () => {
    const s = await sandbox({ linear: true });
    const run = await s.run(["look"]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(lines(run.out).at(-2)).toMatch(/^linear: OK check workspace acme, you are ada /);
    expect(run.out).not.toContain(KEY);
  });

  it("refuses when check is not OK", async () => {
    const s = await sandbox({ linear: true });
    const run = await s.run(["look"], { env: { DEVFLOW_LINEAR_KEY: "" } });
    expect(run.code).toBe(1);
    expect(lines(run.out).at(-1)).toMatch(/^REFUSED look: linear: REFUSED no Linear key/);
    expect(run.err).toMatch(/^linear: REFUSED no Linear key/m);
  });

  it("refuses with every reason on stderr and the first in the answer", async () => {
    const s = await sandbox();
    s.writeRequest(DEMO);
    await s.git("switch", "-q", "-c", `build/${DEMO}`);
    put(s.cwd, { "new.txt": "x\n" });
    const run = await s.run(["look"]);
    expect(run.code).toBe(1);
    expect(lines(run.out)[0]).toBe(`branch: build/${DEMO}, uncommitted work`);
    expect(lines(run.out).at(-1)).toBe("REFUSED look: there is uncommitted work");
    expect(lines(run.err)).toEqual(["there is uncommitted work", OPEN]);
  });

  it("names the open request of this checkout in the answer", async () => {
    const s = await sandbox();
    s.writeRequest(DEMO);
    await s.git("switch", "-q", "-c", `build/${DEMO}`);
    const run = await s.run(["look"]);
    expect(lines(run.out).at(-1)).toBe(`REFUSED look: ${OPEN}`);
  });

  it("only notes that there is no origin and no gh sign-in", async () => {
    const s = await sandbox({ origin: false });
    s.signOut();
    const run = await s.run(["look"]);
    expect(run.code).toBe(0);
    expect(lines(run.out)).toEqual([
      "branch: main, clean",
      "open requests: none",
      `origin: none (${NO_PR})`,
      `gh: not signed in (${NO_PR})`,
      "overlap: not checked (NO_REMOTE)",
      "OK look you can start here",
    ]);
  });

  it("only notes a project without request.sh", async () => {
    const s = await sandbox({ stubRequest: true });
    rmSync(join(s.cwd, "scripts/team/request.sh"));
    await s.git("commit", "-qam", "chore: no script");
    const run = await s.run(["look"]);
    expect(run.code).toBe(0);
    expect(run.out).toContain(
      "overlap: not checked (this project has no scripts/team/request.sh)\n",
    );
  });

  it("lists at most 20 BRANCH, AREA and CLAIM lines of overlap, then how many more", async () => {
    const s = await sandbox({ stubRequest: true });
    const branches = Array.from({ length: 23 }, (_, i) => `BRANCH build/x-${i} files=1`);
    s.answers("overlap", {
      out: [
        "other text",
        ...branches,
        "  AREA apps/web 2",
        "CLAIM db-schema x",
        "RESULT overlap OK branches=23 shared=0",
        "",
      ].join("\n"),
    });
    const run = await s.run(["look"]);
    const all = lines(run.out);
    expect(all.filter((l) => /BRANCH|AREA|CLAIM/.test(l))).toEqual(branches.slice(0, 20));
    expect(all).toContain("... and 5 more");
    expect(run.out).not.toContain("other text");
    expect(s.requestCalls()).toEqual([["overlap"]]);
  });

  it("shows the branches and claims the real request.sh finds", async () => {
    const s = await sandbox();
    await s.otherPushes(["20260101-theirs"], { "apps/web/a.ts": "x\n" });
    const run = await s.run(["look"]);
    expect(run.out).toMatch(/^BRANCH build\/20260101-theirs files=1 last=Test, /m);
    expect(run.out).toMatch(/^ {2}AREA apps\/web 1$/m);
  });
});

describe("look with an id", () => {
  async function mine() {
    const s = await sandbox();
    expect((await s.team("new", "demo")).code).toBe(0);
    put(s.cwd, { "a.txt": "mine\n", "b.txt": "mine\n", "c.txt": "mine\n", "d.txt": "mine\n" });
    await s.git("add", "-A");
    await s.git("commit", "-qm", "feat: mine");
    return s;
  }

  it("says that it shares no file, also with uncommitted work", async () => {
    const s = await mine();
    put(s.cwd, { "new.txt": "x\n" });
    const run = await s.run(["look", DEMO]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(lines(run.out)).toEqual([`OK look ${DEMO} shares no file with another request`]);
  });

  it("prints every SHARED line and names the first three files", async () => {
    const s = await mine();
    const theirs = Object.fromEntries(["a", "b", "c", "d"].map((n) => [`${n}.txt`, "theirs\n"]));
    await s.otherPushes(["20260101-theirs"], theirs);
    const run = await s.run(["look", DEMO]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(lines(run.out).filter((l) => l.includes("SHARED"))).toEqual(
      ["a", "b", "c", "d"].map((n) => `  SHARED ${n}.txt`),
    );
    expect(lines(run.out).at(-1)).toBe(`OK look ${DEMO} shares 4 files: a.txt, b.txt, c.txt`);
    expect(run.out).toContain("BRANCH build/20260101-theirs");
  });

  it("prints all SHARED lines beyond the limit of 20, and counts a file once", async () => {
    const s = await sandbox({ stubRequest: true });
    s.writeRequest(DEMO);
    const shared = Array.from({ length: 25 }, (_, i) => `  SHARED f${i % 24}`);
    s.answers("overlap", { out: `${shared.join("\n")}\nRESULT overlap OK branches=2 shared=25\n` });
    const run = await s.run(["look", DEMO]);
    expect(lines(run.out)).toEqual([...shared, `OK look ${DEMO} shares 24 files: f0, f1, f2`]);
    expect(s.requestCalls()).toEqual([["overlap", DEMO]]);
  });

  it("does not say that nothing is shared when there is no local branch", async () => {
    const s = await sandbox();
    s.writeRequest(DEMO);
    const run = await s.run(["look", DEMO]);
    expect(run).toMatchObject({
      code: 1,
      out: `REFUSED ${DEMO} has no local branch here to compare\n`,
    });
  });

  it("fails when overlap fails", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(DEMO);
    expect(await s.run(["look", DEMO])).toMatchObject({ code: 1, out: "FAILED NO_REMOTE\n" });
  });

  it("refuses an id that is not here", async () => {
    const s = await sandbox();
    const run = await s.run(["look", DEMO]);
    expect(run).toMatchObject({ code: 1, out: `REFUSED no request ${DEMO} in this checkout\n` });
  });

  it.each([[["look", "a", "b"]], [["look", "--files"]], [["look", "demo"]]])(
    "answers %j with exit 2",
    async (args) => {
      const s = await sandbox({ origin: false });
      expect((await s.run(args)).code).toBe(2);
    },
  );
});
