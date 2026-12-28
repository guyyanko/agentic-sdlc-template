// `devflow start`: the claim, then `request.sh new`, then the board. Against the real request.sh
// or a stub of it, and the fake Linear.
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createContext } from "../../../../scripts/devflow/core/context.ts";
import { linear, reachedLinear } from "../../../../scripts/devflow/flow/linear.ts";
import { uid } from "../fake/index.ts";
import { cleanup, DEMO, KEY, put, type Sandbox, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 120_000 });
afterEach(cleanup);

const BRANCH = `build/${DEMO}`;
const START = ["start", "demo", "--kind", "feat", "--size", "small"];
const CLAIMING = [...START, "--issue", "ACME-14", "--area", "web"];
const BOARD = `# Board: ${DEMO}

| Task | Title | Group | Status | Rounds | Branch |
|---|---|---|---|---|---|
`;
/** An empty "## All", and no hint in a comment, which `prompt` would refuse. */
const NOTES = `# Notes for every prompt: ${DEMO}

## All
`;
const lines = (text: string) => text.split("\n").slice(0, -1);
const last = (text: string) => lines(text).at(-1) ?? "";
const read = (s: Sandbox, file: string) => readFileSync(join(s.request(DEMO), file), "utf8");

const issue = (s: Sandbox) =>
  s.world.issues.find((i) => i.number === 14) as NonNullable<Sandbox["world"]["issues"][number]>;
const stateName = (s: Sandbox) => s.world.states.find((x) => x.id === issue(s).stateId)?.name;
const labelNames = (s: Sandbox) =>
  issue(s).labelIds.map((id) => s.world.labels.find((l) => l.id === id)?.name);

/** No branch of the request here or on origin, and no folder. */
async function nothingMade(s: Sandbox): Promise<void> {
  expect(await s.git("branch", "--list", "build/*")).toBe("");
  expect(await s.git("symbolic-ref", "--short", "HEAD")).toBe("main");
  expect(existsSync(s.request(DEMO))).toBe(false);
}

/** A stub request.sh whose `new` works, and the folder it would have made. */
function stubMade(s: Sandbox, files: Record<string, string> = {}): void {
  s.writeRequest(DEMO, { status: "triage" }, files);
  s.answers("new", { out: `ID=${DEMO}\nBRANCH=${BRANCH}\nDIR=${s.request(DEMO)}\n` });
}

describe("start with the real request.sh", () => {
  it("makes the branch, the folder, the empty board and notes.md, without Linear", async () => {
    const s = await sandbox();
    const run = await s.run(START);
    expect(run, run.out + run.err).toMatchObject({ code: 0, err: "" });
    expect(lines(run.out)).toEqual([s.request(DEMO), `OK ${DEMO} started on ${BRANCH}`]);
    expect(await s.git("symbolic-ref", "--short", "HEAD")).toBe(BRANCH);
    expect(read(s, "meta")).toContain("kind=feat\nsize=small\n");
    expect(read(s, "board.md")).toBe(BOARD);
    expect(read(s, "notes.md")).toBe(NOTES);
    for (const file of ["issue", "request.md"]) {
      expect(existsSync(join(s.request(DEMO), file)), file).toBe(false);
    }
    expect(await s.git("ls-remote", "--heads", "origin", BRANCH)).toContain(BRANCH);
  });

  it("claims the issue first, keeps its id and never shows the key, with Linear", async () => {
    const s = await sandbox({ linear: true });
    // Not a work package, which would get no size.
    issue(s).labelIds = [];
    const run = await s.run(CLAIMING);
    expect(run.code, run.out + run.err).toBe(0);
    expect(lines(run.out)).toEqual([
      s.request(DEMO),
      `OK ${DEMO} started on ${BRANCH}; ACME-14 is yours`,
    ]);
    expect(run.err).toMatch(/^OK ACME-14 claimed: In Progress, feat, small, web/m);
    expect(read(s, "issue")).toBe("ACME-14\n");
    expect(issue(s).assigneeId).toBe(s.world.viewerId);
    expect(stateName(s)).toBe("In Progress");
    expect(labelNames(s)).toEqual(expect.arrayContaining(["feat", "small", "web"]));
    expect(run.out + run.err + read(s, "issue") + read(s, "board.md")).not.toContain(KEY);
  });

  it("works with Linear and no --issue, notes that none is linked and asks Linear nothing", async () => {
    const s = await sandbox({ linear: true });
    const run = await s.run(START);
    expect(run.code, run.out + run.err).toBe(0);
    expect(run.err).toBe("note: no Linear issue is linked\n");
    expect(last(run.out)).toBe(`OK ${DEMO} started on ${BRANCH}`);
    expect(s.fake?.requests).toEqual([]);
  });

  it("says the issue is held when new fails, and the same command with --again then works", async () => {
    const s = await sandbox({ linear: true });
    const origin = await s.git("remote", "get-url", "origin");
    await s.git("remote", "set-url", "origin", join(s.origin, "not-there"));
    const run = await s.run(CLAIMING);
    expect(run.code).toBe(1);
    expect(last(run.out)).toBe(
      "FAILED ACME-14 is claimed, but the request was not made: FETCH_FAILED; fix it and run the same command with --again",
    );
    expect(issue(s).assigneeId).toBe(s.world.viewerId);
    await nothingMade(s);

    await s.git("remote", "set-url", "origin", origin);
    const again = await s.run([...CLAIMING, "--again"]);
    expect(again.code, again.out + again.err).toBe(0);
    expect(last(again.out)).toBe(`OK ${DEMO} started on ${BRANCH}; ACME-14 is yours`);
  });

  it("passes on what new refuses, and says the issue is held when it was claimed", async () => {
    const s = await sandbox({ linear: true });
    await s.git("branch", BRANCH);
    const plain = await s.run(START);
    expect([plain.code, last(plain.out)]).toEqual([1, "REFUSED branch_exists"]);
    const claimed = await s.run(CLAIMING);
    expect(last(claimed.out)).toBe(
      "FAILED ACME-14 is claimed, but the request was not made: branch_exists; fix it and run the same command with --again",
    );
    expect(existsSync(s.request(DEMO))).toBe(false);
  });

  it("run twice, is refused before a second claim and leaves the board as it is", async () => {
    const s = await sandbox({ linear: true });
    expect((await s.run(CLAIMING)).code).toBe(0);
    put(s.request(DEMO), { "board.md": "my board\n" });
    const asked = s.fake?.requests.length;
    const run = await s.run(CLAIMING);
    expect(run.code).toBe(1);
    expect(last(run.out)).toContain(`REFUSED ${DEMO} is open in this checkout`);
    expect(s.fake?.requests.length).toBe(asked);
    expect(read(s, "board.md")).toBe("my board\n");
  });

  it.each([
    ["taken", { assigneeId: uid(2, 3) }, "REFUSED ACME-14 is assigned to grace; not yours"],
    [
      "finished",
      { stateId: uid(3, 5) },
      "REFUSED ACME-14 is Done; a finished issue cannot be claimed",
    ],
    ["deleted", { trashed: true }, "REFUSED ACME-14 is deleted in Linear"],
  ])("passes on the refusal of a %s issue and makes nothing", async (_, change, line) => {
    const s = await sandbox({ linear: true });
    Object.assign(issue(s), change);
    const run = await s.run(CLAIMING);
    expect([run.code, last(run.out)]).toEqual([1, line]);
    await nothingMade(s);
  });

  it("makes nothing when Linear is away at the claim", async () => {
    const s = await sandbox({ linear: true });
    s.fake?.fail({ kind: "http_500", times: 1000 });
    const run = await s.run(CLAIMING);
    expect(run.code).toBe(1);
    expect(last(run.out)).toMatch(/^FAILED /);
    expect(last(run.out)).not.toContain("is claimed, but");
    await nothingMade(s);
  });
});

describe("start before anything is made", () => {
  it.each([
    ["no slug", ["start", "--kind", "feat", "--size", "small"]],
    ["two slugs", [...START, "more"]],
    ["a bad slug", ["start", "Demo", "--kind", "feat", "--size", "small"]],
    ["a slug of one letter", ["start", "d", "--kind", "feat", "--size", "small"]],
    ["no kind", ["start", "demo", "--size", "small"]],
    ["a bad kind", ["start", "demo", "--kind", "idea", "--size", "small"]],
    ["no size", ["start", "demo", "--kind", "feat"]],
    ["a bad size", ["start", "demo", "--kind", "feat", "--size", "huge"]],
    ["--area without --issue", [...START, "--area", "web"]],
    ["--again without --issue", [...START, "--again"]],
    ["--issue without --area", [...START, "--issue", "ACME-14"]],
    ["an issue as a UUID", [...START, "--issue", uid(8, 14), "--area", "web"]],
    ["an issue in small letters", [...START, "--issue", "acme-14", "--area", "web"]],
    ["an option without a value", [...START, "--issue"]],
    ["an option as a value", [...START, "--issue", "ACME-14", "--area", "--again"]],
    ["an option twice", [...START, "--kind", "feat"]],
    ["--again twice", [...CLAIMING, "--again", "--again"]],
    ["an unknown option", [...START, "--force"]],
    ["an area that claim does not know", [...START, "--issue", "ACME-14", "--area", "moon"]],
  ])("is a usage error for %s", async (_, args) => {
    const s = await sandbox({ linear: true, stubRequest: true });
    const run = await s.run(args);
    expect(run.code, run.out + run.err).toBe(2);
    expect(run.out).toBe("");
    expect(run.err).toContain("devflow start SLUG");
    expect(s.requestCalls()).toEqual([]);
    expect(issue(s).assigneeId).toBeNull();
  });

  it("says that --issue needs --area", async () => {
    const s = await sandbox({ linear: true, stubRequest: true });
    const run = await s.run([...START, "--issue", "ACME-14"]);
    expect([run.code, lines(run.err)[0]]).toEqual([2, "--issue needs --area"]);
  });

  it("says that an option needs a value when a dash word follows it", async () => {
    const s = await sandbox({ linear: true, stubRequest: true });
    const run = await s.run([...START, "--issue", "ACME-14", "--area", "-web"]);
    expect([run.code, lines(run.err)[0]]).toEqual([2, "--area needs a value"]);
  });

  it("refuses uncommitted work before the claim and before request.sh", async () => {
    const s = await sandbox({ linear: true, stubRequest: true });
    put(s.cwd, { "new.txt": "x\n" });
    const run = await s.run(CLAIMING);
    expect([run.code, last(run.out)]).toEqual([1, "REFUSED there is uncommitted work"]);
    expect(s.fake?.requests).toEqual([]);
    expect(s.requestCalls()).toEqual([]);
  });

  it("refuses --issue without devflow.config.json and opens no key file", async () => {
    const s = await sandbox({ stubRequest: true });
    // The word of a key file that was opened would be hidden in the answer.
    put(s.home, { ".config/devflow/linear.key": "devflow.config.json\n" });
    const run = await s.run(CLAIMING);
    expect([run.code, last(run.out)]).toEqual([
      1,
      "REFUSED this project has no devflow.config.json, so it has no Linear board",
    ]);
    expect(s.requestCalls()).toEqual([]);
  });

  it("does not count a Linear command without settings as one that may read a key", async () => {
    const s = await sandbox();
    const io = { cwd: s.cwd, env: { HOME: s.home }, out: () => {}, err: () => {} };
    const ctx = createContext(io, "optional", () => {});
    await linear(ctx, ["claim", "ACME-14", "--kind", "feat", "--area", "web"]);
    expect(reachedLinear(ctx)).toBe(false);
  });

  it("refuses a project without request.sh before it claims the issue", async () => {
    const s = await sandbox({ linear: true });
    rmSync(join(s.cwd, "scripts/team/request.sh"));
    await s.git("commit", "-q", "-a", "-m", "chore: no script");
    const run = await s.run(CLAIMING);
    expect([run.code, last(run.out)]).toEqual([
      1,
      "REFUSED this project has no scripts/team/request.sh",
    ]);
    expect(s.fake?.requests).toEqual([]);
  });
});

describe("start around a stub request.sh", () => {
  it("gives new the slug, kind and size, and passes on only its Note lines", async () => {
    const s = await sandbox({ stubRequest: true });
    stubMade(s);
    s.answers("new", {
      out: `from the code graph\nID=${DEMO}\n`,
      err: "To origin\nNote: build/x was not pushed this time.\n",
    });
    const run = await s.run(START);
    expect(run.code, run.out + run.err).toBe(0);
    expect(s.requestCalls()).toEqual([["new", "demo", "--kind", "feat", "--size", "small"]]);
    expect(run.err).toBe("Note: build/x was not pushed this time.\n");
    expect(lines(run.out)).toEqual([s.request(DEMO), `OK ${DEMO} started on ${BRANCH}`]);
  });

  it("never overwrites a board.md or a notes.md that is there", async () => {
    const s = await sandbox({ stubRequest: true });
    stubMade(s, { "board.md": "my board\n", "notes.md": "my notes\n" });
    expect((await s.run(START)).code).toBe(0);
    expect(read(s, "board.md")).toBe("my board\n");
    expect(read(s, "notes.md")).toBe("my notes\n");
  });

  it("keeps what to do next whole after a long reason, and puts the details on stderr", async () => {
    const s = await sandbox({ linear: true, stubRequest: true });
    s.answers("new", {
      out: `RESULT ${DEMO} FAILED ${"long ".repeat(80)}\n`,
      err: "a made-up stderr line\n",
      code: 1,
    });
    const run = await s.run(CLAIMING);
    const line = last(run.out);
    expect(line).toMatch(/^FAILED ACME-14 is claimed, but the request was not made: long long /);
    expect(line.endsWith("; fix it and run the same command with --again")).toBe(true);
    expect(Array.from(line).length).toBeLessThanOrEqual(200);
    expect(run.err).toContain("a made-up stderr line\n");
  });

  it("says so when new ends without a result, without an issue", async () => {
    const s = await sandbox({ stubRequest: true });
    s.answers("new", { code: 2 });
    const run = await s.run(START);
    expect([run.code, last(run.out)]).toEqual([1, "FAILED request.sh failed without a result"]);
  });

  it("says the request was made and the issue is held when the folder cannot be filled in", async () => {
    const s = await sandbox({ linear: true, stubRequest: true });
    stubMade(s, { issue: "" });
    chmodSync(join(s.request(DEMO), "issue"), 0o400);
    const run = await s.run(CLAIMING);
    expect(run.code).toBe(1);
    expect(last(run.out)).toMatch(
      new RegExp(`^FAILED ${DEMO} was made and ACME-14 is yours, but its folder was not filled in`),
    );
  });

  it("does not answer OK when board.md cannot be written", async () => {
    const s = await sandbox({ stubRequest: true });
    stubMade(s);
    chmodSync(s.request(DEMO), 0o500);
    try {
      const run = await s.run(START);
      expect(run.code).toBe(1);
      expect(last(run.out)).toMatch(
        new RegExp(`^FAILED ${DEMO} was made, but .* not filled in; write board.md by hand`),
      );
    } finally {
      chmodSync(s.request(DEMO), 0o700);
    }
  });

  it("does not claim success when new names no request", async () => {
    const s = await sandbox({ stubRequest: true });
    const run = await s.run(START);
    expect(run.code).toBe(1);
    expect(last(run.out)).toMatch(/^FAILED demo was made, but its folder was not filled in/);
  });
});
