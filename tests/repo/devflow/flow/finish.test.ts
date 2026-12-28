// `devflow finish`: `request.sh close` or `next`, the follow-ups, Linear and the leftovers. Against
// the real request.sh or a stub of it, a stub gh and the fake Linear.
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createState } from "../../../../scripts/devflow/core/state.ts";
import { uid } from "../fake/index.ts";
import {
  cleanup,
  DEMO,
  KEY,
  type ProjectOptions,
  put,
  readyRequest,
  type Sandbox,
  sandbox,
} from "./helpers.ts";

vi.setConfig({ testTimeout: 180_000 });
afterEach(cleanup);

const BRANCH = `build/${DEMO}`;
const FINISH = ["finish", DEMO];
const MOVED = `- [web] a made-up follow-up (from ${DEMO})\n`;
const UNCHANGED = "note: ACME-14 is unchanged in Linear";
const DEALT = "note: ACME-14 was dealt with by an earlier finish and is unchanged in Linear\n";
const lines = (text: string) => text.split("\n").slice(0, -1);
const last = (text: string) => lines(text).at(-1) ?? "";
const backlog = (s: Sandbox) => join(s.cwd, ".build/backlog.md");
const backlogText = (s: Sandbox) =>
  existsSync(backlog(s)) ? readFileSync(backlog(s), "utf8") : null;
const meta = (s: Sandbox) => readFileSync(join(s.request(DEMO), "meta"), "utf8");
const issueFile = (s: Sandbox) => readFileSync(join(s.request(DEMO), "issue"), "utf8");
const makeSpike = (s: Sandbox) =>
  writeFileSync(join(s.request(DEMO), "meta"), meta(s).replace("kind=feat", "kind=spike"));
/** The id of 50 characters: the longest there can be. */
const LONG = `20260105-${"s".repeat(41)}`;

const issue = (s: Sandbox) =>
  s.world.issues.find((i) => i.number === 14) as NonNullable<Sandbox["world"]["issues"][number]>;
const stateName = (s: Sandbox) => s.world.states.find((x) => x.id === issue(s).stateId)?.name;
const setState = (s: Sandbox, name: string) => {
  issue(s).stateId = s.world.states.find((x) => x.name === name)?.id as string;
};

/** The request of the real request.sh, on its branch, its pull request merged. */
async function merged(o: ProjectOptions & { linear?: boolean } = {}): Promise<Sandbox> {
  const s = await sandbox(o);
  await readyRequest(s);
  await s.git("switch", "-q", BRANCH);
  s.prView("MERGED", await s.git("rev-parse", "HEAD"));
  if (o.linear) {
    setState(s, "In Review");
    issue(s).assigneeId = uid(2, 1);
  }
  return s;
}

/** A stub request.sh that closes, and a request folder written by hand. */
async function stubbed(
  files: Record<string, string> = {},
  o: { linear?: boolean } = {},
): Promise<Sandbox> {
  const s = await sandbox({ ...o, stubRequest: true });
  s.writeRequest(DEMO, {}, files);
  s.answers("close", { out: `RESULT ${DEMO} CLOSED\n` });
  s.answers("next", { out: `OLD_TIP=abc123\nRESULT ${DEMO} NEXT_READY\n` });
  if (o.linear) setState(s, "In Review");
  return s;
}

describe("finish with the real request.sh", () => {
  it("closes, moves the follow-ups and names the leftovers, without Linear; twice is OK", async () => {
    const s = await merged();
    await s.git("branch", "task-a");
    const followUps = readFileSync(join(s.request(DEMO), "follow-ups.md"), "utf8");
    const run = await s.run(FINISH);
    expect(run.code, run.out + run.err).toBe(0);
    expect(lines(run.out)).toEqual([
      expect.stringMatching(/^CODEGRAPH_CALLS=7 since=/),
      `left over: task-a (T1, merged); look at it, then: request.sh cleanup ${DEMO} task-a`,
      `OK ${DEMO} closed; 1 follow-up moved to the backlog`,
    ]);
    // Without settings the issue of the folder cannot be set.
    expect(lines(run.err)).toEqual([UNCHANGED]);
    expect(backlogText(s)).toBe(MOVED);
    expect(readFileSync(join(s.request(DEMO), "follow-ups.md"), "utf8")).toBe(followUps);
    expect(meta(s)).toContain("status=done\n");
    expect(await s.git("branch", "--list", BRANCH)).toBe("");
    expect(await s.git("branch", "--list", "task-a")).toContain("task-a");

    const again = await s.run(FINISH);
    expect(again.code, again.out + again.err).toBe(0);
    expect(last(again.out)).toBe(`OK ${DEMO} closed; 0 follow-ups moved to the backlog`);
    expect(backlogText(s)).toBe(MOVED);
  });

  it("sets the issue to Done, never shows the key, and is OK when run again", async () => {
    const s = await merged({ linear: true });
    const run = await s.run(FINISH);
    expect(run.code, run.out + run.err).toBe(0);
    expect(last(run.out)).toBe(
      `OK ${DEMO} closed; 1 follow-up moved to the backlog; ACME-14 is Done`,
    );
    expect(stateName(s)).toBe("Done");
    const again = await s.run(FINISH);
    expect(last(again.out)).toBe(`OK ${DEMO} closed; 0 follow-ups moved to the backlog`);
    expect(again.err).toContain(DEALT);
    expect(issueFile(s)).toBe("ACME-14\nfinished\n");
    expect(run.out + run.err + again.out + again.err + backlogText(s)).not.toContain(KEY);
    expect(backlogText(s)).toBe(MOVED);
  });

  it("leaves an archived issue alone with a note and answers OK", async () => {
    const s = await merged({ linear: true });
    issue(s).archivedAt = "2026-01-06T09:00:00.000Z";
    const run = await s.run(FINISH);
    expect(run.code, run.out + run.err).toBe(0);
    expect(last(run.out)).toBe(`OK ${DEMO} closed; 1 follow-up moved to the backlog`);
    expect(run.err).toContain(
      "REFUSED ACME-14 is archived in Linear; restore it there first\nnote: a later finish leaves ACME-14 as it is; after restoring it, set it to Done by hand\n",
    );
    expect(stateName(s)).toBe("In Review");
    expect(s.fake?.requests.map((r) => r.operation)).not.toContain("WriteIssueUpdate");
  });

  it.each([
    ["merged yet", "OPEN", `REFUSED the pull request of ${DEMO} is not merged yet`],
    ["readable", "", "FAILED GH_FAILED"],
  ])("changes nothing when the pull request is not %s", async (_, state, line) => {
    const s = await merged({ linear: true });
    s.prView(state);
    const run = await s.run(FINISH);
    expect([run.code, last(run.out)]).toEqual([1, line]);
    expect(backlogText(s)).toBeNull();
    expect(s.fake?.requests).toEqual([]);
    expect(await s.git("symbolic-ref", "--short", "HEAD")).toBe(BRANCH);
  });

  it("passes on what close refuses and moves nothing", async () => {
    const s = await merged({ linear: true });
    put(s.cwd, { "new.txt": "x\n" });
    const run = await s.run(FINISH);
    expect([run.code, last(run.out)]).toEqual([1, "REFUSED dirty"]);
    expect(backlogText(s)).toBeNull();
    expect(s.fake?.requests).toEqual([]);
  });

  it("passes on that close keeps unmerged work, and moves nothing", async () => {
    const s = await merged({ linear: true });
    put(s.cwd, { "later.txt": "x\n" });
    await s.git("add", "later.txt");
    await s.git("commit", "-q", "-m", "feat: later");
    const tip = await s.git("rev-parse", "HEAD");
    const run = await s.run(FINISH);
    expect([run.code, last(run.out)]).toEqual([
      1,
      `REFUSED ${BRANCH} has commits that main does not have; nothing was removed. Publish them, then finish again after that merge`,
    ]);
    expect(run.err).toBe("");
    expect(await s.git("rev-parse", BRANCH)).toBe(tip);
    expect(backlogText(s)).toBeNull();
    expect(s.fake?.requests).toEqual([]);
    expect(stateName(s)).toBe("In Review");
  });

  it.each([
    ["there is no key", { DEVFLOW_LINEAR_KEY: "" }, "acme", "no Linear key: save it"],
    ["the key opens another workspace", {}, "other", "the key opens the workspace"],
  ])(
    "answers FAILED when %s, and sets Done when run again after the fix",
    async (_, env, urlKey, reason) => {
      const s = await merged({ linear: true });
      s.world.workspace.urlKey = urlKey;
      const run = await s.run(FINISH, { env });
      expect(run.code).toBe(1);
      expect(last(run.out)).toMatch(
        new RegExp(
          `^FAILED ${DEMO} is closed, but ACME-14 was not set to Done; run the same command again \\(${reason}`,
        ),
      );
      // The whole reason, which the answer line may cut.
      expect(run.err).toMatch(new RegExp(`^FAILED ${reason}`, "m"));
      expect(meta(s)).toContain("status=done\n");
      expect(backlogText(s)).toBe(MOVED);
      expect(stateName(s)).toBe("In Review");

      s.world.workspace.urlKey = "acme";
      const fixed = await s.run(FINISH);
      expect(fixed.code, fixed.out + fixed.err).toBe(0);
      expect(last(fixed.out)).toBe(
        `OK ${DEMO} closed; 0 follow-ups moved to the backlog; ACME-14 is Done`,
      );
      expect(stateName(s)).toBe("Done");
      expect(backlogText(s)).toBe(MOVED);
    },
  );

  it.each([
    ["every request", undefined],
    ["only the change", "WriteIssueUpdate"],
  ])(
    "says what is done when Linear fails for %s, and works when run again",
    async (_, operation) => {
      const s = await merged({ linear: true });
      // Once: the next run finds Linear answering again.
      s.fake?.fail({ kind: "forbidden", times: 1, ...(operation ? { operation } : {}) });
      const run = await s.run(FINISH);
      expect(run.code).toBe(1);
      expect(last(run.out)).toMatch(
        new RegExp(
          `^FAILED ${DEMO} is closed, but ACME-14 was not set to Done; run the same command again \\(`,
        ),
      );
      expect(backlogText(s)).toBe(MOVED);
      expect(meta(s)).toContain("status=done\n");
      expect(stateName(s)).toBe("In Review");

      const fresh = await s.run(FINISH);
      expect(fresh.code, fresh.out + fresh.err).toBe(0);
      expect(stateName(s)).toBe("Done");
      expect(backlogText(s)).toBe(MOVED);
    },
  );

  it("changes nothing in Linear for --abandon", async () => {
    const s = await merged({ linear: true });
    const run = await s.run([...FINISH, "--abandon"]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(last(run.out)).toBe(`OK ${DEMO} closed; 1 follow-up moved to the backlog`);
    expect(run.err).toContain(`${UNCHANGED}\n`);
    expect(s.fake?.requests).toEqual([]);
    expect(meta(s)).toContain("status=cancelled\n");
  });

  it.each([
    ["into another branch", "release", [], "was merged into another branch than main"],
    ["into another branch", "release", ["--milestone"], "was merged into another branch than main"],
    ["into an unnamed branch", null, [], "GitHub did not say which branch"],
    ["into an unnamed branch", null, ["--milestone"], "GitHub did not say which branch"],
  ])("removes, moves and sends nothing when merged %s (%j, %j)", async (_, base, flags, words) => {
    const s = await merged({ linear: true });
    const tip = await s.git("rev-parse", "HEAD");
    s.prView("MERGED", tip, base);
    const run = await s.run([...FINISH, ...flags]);
    expect(run.code).toBe(1);
    expect(last(run.out)).toMatch(/^REFUSED /);
    expect(last(run.out)).toContain(words);
    expect(last(run.out)).toContain("nothing was removed");
    expect(run.err).toBe("");
    expect(await s.git("rev-parse", BRANCH)).toBe(tip);
    expect(await s.git("symbolic-ref", "--short", "HEAD")).toBe(BRANCH);
    expect(backlogText(s)).toBeNull();
    expect(s.fake?.requests).toEqual([]);
    expect(stateName(s)).toBe("In Review");
    expect(issueFile(s)).toBe("ACME-14\n");
  });

  it("refuses --no-pr for a feature with commits that main does not have, and moves nothing", async () => {
    const s = await merged({ linear: true });
    const tip = await s.git("rev-parse", "HEAD");
    s.prView("OPEN");
    const run = await s.run([...FINISH, "--no-pr"]);
    expect([run.code, last(run.out)]).toEqual([
      1,
      `REFUSED --no-pr is for a spike. ${BRANCH} has commits main does not have; nothing was removed. Publish them, finish after that merge`,
    ]);
    expect(await s.git("rev-parse", BRANCH)).toBe(tip);
    expect(backlogText(s)).toBeNull();
    expect(s.fake?.requests).toEqual([]);
  });

  it("changes nothing in Linear for --no-pr", async () => {
    const s = await merged({ linear: true });
    makeSpike(s);
    s.prView("OPEN");
    const run = await s.run([...FINISH, "--no-pr"]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(run.err).toContain(`${UNCHANGED}\n`);
    expect(s.fake?.requests).toEqual([]);
    expect(backlogText(s)).toBe(MOVED);
    expect(meta(s)).toContain("status=done\n");
  });

  it("leaves the follow-ups for --handover, and is OK when run again", async () => {
    const s = await merged({ linear: true });
    expect((await s.team("push", DEMO)).code).toBe(0);
    const run = await s.run([...FINISH, "--handover"]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(last(run.out)).toBe(
      `OK ${DEMO} closed and handed over; its follow-ups stay in its folder`,
    );
    expect(run.err).toContain(`${UNCHANGED}\n`);
    expect(backlogText(s)).toBeNull();
    expect(s.fake?.requests).toEqual([]);
    expect(meta(s)).toContain("status=handed_over\n");

    const again = await s.run([...FINISH, "--handover"]);
    expect([again.code, again.out]).toEqual([
      0,
      `OK ${DEMO} was handed over already; nothing was done\n`,
    ]);
  });

  it("prepares the next milestone with next, prints OLD_TIP and leaves Linear alone", async () => {
    const s = await merged({ linear: true });
    const tip = await s.git("rev-parse", "HEAD");
    const run = await s.run([...FINISH, "--milestone"]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(lines(run.out)).toEqual([
      `OLD_TIP=${tip}`,
      `OK ${DEMO} ready for the next milestone; 1 follow-up moved to the backlog`,
    ]);
    expect(run.err).toContain(`${UNCHANGED}\n`);
    expect(s.fake?.requests).toEqual([]);
    expect(await s.git("symbolic-ref", "--short", "HEAD")).toBe(BRANCH);
    expect(meta(s)).toContain("status=running\n");
  });
});

describe("finish around a stub request.sh", () => {
  it.each([
    [[], ["close", DEMO]],
    [["--abandon"], ["close", DEMO, "--abandon"]],
    [["--no-pr"], ["close", DEMO, "--no-pr"]],
    [["--handover"], ["close", DEMO, "--handover"]],
    [["--milestone"], ["next", DEMO]],
  ])("runs for %j the request.sh command %j", async (flags, call) => {
    const s = await stubbed();
    expect((await s.run([...FINISH, ...flags])).code).toBe(0);
    expect(s.requestCalls()).toEqual([call]);
  });

  it.each([
    ["no id", ["finish"]],
    ["a bad id", ["finish", "../other"]],
    ["two ids", [...FINISH, DEMO]],
    ["two endings", [...FINISH, "--abandon", "--no-pr"]],
    ["one ending twice", [...FINISH, "--milestone", "--milestone"]],
    ["an unknown option", [...FINISH, "--force"]],
  ])("is a usage error for %s", async (_, args) => {
    const s = await stubbed();
    const run = await s.run(args);
    expect(run.code, run.out + run.err).toBe(2);
    expect(s.requestCalls()).toEqual([]);
  });

  it("refuses a request that is not here", async () => {
    const s = await stubbed();
    const run = await s.run(["finish", "20260101-other"]);
    expect([run.code, last(run.out)]).toEqual([
      1,
      "REFUSED no request 20260101-other in this checkout",
    ]);
    expect(s.requestCalls()).toEqual([]);
  });

  it.each([
    ["close", [], "REFUSED pr_not_merged", `REFUSED the pull request of ${DEMO} is not merged yet`],
    [
      "next",
      ["--milestone"],
      "REFUSED pr_not_merged",
      `REFUSED the pull request of ${DEMO} is not merged yet`,
    ],
    ["next", ["--milestone"], "REFUSED head_mismatch", "REFUSED head_mismatch"],
    ["close", [], "FAILED update_main", "FAILED update_main"],
  ])("passes on from %s %j: %s", async (name, flags, result, line) => {
    const s = await stubbed({ "follow-ups.md": "- one\n", issue: "ACME-14\n" }, { linear: true });
    const [word, rest] = result.split(" ");
    s.answers(name, { out: `OLD_TIP=abc\nRESULT ${DEMO} ${word} ${rest}\n`, code: 1 });
    const run = await s.run([...FINISH, ...flags]);
    expect(run.code).toBe(1);
    expect(last(run.out)).toBe(line);
    expect(lines(run.out)).toHaveLength(1);
    expect(backlogText(s)).toBeNull();
    expect(s.fake?.requests).toEqual([]);
  });

  it("prints the CODEGRAPH_CALLS and OLD_TIP lines and the notes, and no other line", async () => {
    const s = await stubbed();
    s.answers("close", {
      out: `deleted origin's ${BRANCH}\nCODEGRAPH_CALLS=3 since=2026-01-05T00:00:00Z\nOLD_TIP=abc\nRESULT ${DEMO} CLOSED branch_kept\n`,
      err: "To origin\nNote: could not delete it.\n",
    });
    const run = await s.run(FINISH);
    expect(lines(run.out)).toEqual([
      "CODEGRAPH_CALLS=3 since=2026-01-05T00:00:00Z",
      "OLD_TIP=abc",
      `OK ${DEMO} closed; 0 follow-ups moved to the backlog`,
    ]);
    expect(lines(run.err)).toEqual([
      "Note: could not delete it.",
      `note: ${BRANCH} is checked out in another worktree and was kept`,
    ]);
    expect(backlogText(s)).toBeNull();
  });

  it("joins a wrapped line without indentation, and no heading, table, list or later text", async () => {
    const after = [
      "## Head",
      "| a | b |",
      "* star",
      "+ plus",
      "1. number",
      "> quote",
      "```",
      "---",
    ];
    const s = await stubbed({
      "follow-ups.md": [
        "- one long",
        "wrapped rest",
        "#12 is its number",
        ...after.flatMap((line, i) => [`- item ${i}`, line]),
        "- last",
        "",
        "after an empty line",
        "- next",
        "wraps too",
      ].join("\n"),
    });
    expect((await s.run(FINISH)).code).toBe(0);
    expect(lines(backlogText(s) ?? "")).toEqual(
      [
        "one long wrapped rest #12 is its number",
        ...after.map((_, i) => `item ${i}`),
        "last",
        "next wraps too",
      ].map((item) => `- ${item} (from ${DEMO})`),
    );
  });

  it("waits for a run that is writing the backlog, and then adds nothing twice", async () => {
    const s = await stubbed({ "follow-ups.md": "- one\n" });
    const line = `- one (from ${DEMO})\n`;
    let done = false;
    let run: ReturnType<Sandbox["run"]> | undefined;
    await createState(join(s.cwd, ".build/locks")).lock("backlog", async () => {
      run = s.run(FINISH).finally(() => {
        done = true;
      });
      // The follow-ups come right after request.sh, so this is well past them.
      await vi.waitFor(() => expect(s.requestCalls()).toHaveLength(1), { timeout: 60_000 });
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect([done, backlogText(s)]).toEqual([false, null]);
      writeFileSync(backlog(s), line);
    });
    expect(last((await run)?.out ?? "")).toBe(
      `OK ${DEMO} closed; 0 follow-ups moved to the backlog`,
    );
    expect(backlogText(s)).toBe(line);
  });

  it.each([
    ["a process that is gone", () => "999999999 left", null],
    // The number of a stopped run can be in use again.
    ["a live process, long ago", () => `${process.pid} left`, new Date("2020-01-01T00:00:00.000Z")],
  ])("is not held up by a lock left by %s", async (_, content, at) => {
    const s = await stubbed({ "follow-ups.md": "- one\n" });
    const lock = join(s.cwd, ".build/locks/backlog.lock");
    put(s.cwd, { ".build/locks/backlog.lock": content() });
    if (at) utimesSync(lock, at, at);
    const run = await s.run(FINISH);
    expect(last(run.out)).toBe(`OK ${DEMO} closed; 1 follow-up moved to the backlog`);
    expect(existsSync(lock)).toBe(false);
  });

  it("joins continued lines, adds each once and keeps the backlog's bytes", async () => {
    const s = await stubbed({
      "follow-ups.md": [
        "## Summary",
        "Some words that are no item.",
        "- first thing",
        "  goes on here",
        "",
        "  and after a blank line",
        "  - a part of it",
        "- second thing",
        "",
        "not a part of the second",
        "  nor is this",
        "- second thing",
        `- third (from ${DEMO})`,
        "- there already\r",
        "",
      ].join("\n"),
    });
    const before = Buffer.concat([
      Buffer.from(`- old line\r\n- there already (from ${DEMO})\r\nbytes `),
      Buffer.from([0xff, 0xfe]),
    ]);
    writeFileSync(backlog(s), before);
    const run = await s.run(FINISH);
    expect(last(run.out)).toBe(`OK ${DEMO} closed; 3 follow-ups moved to the backlog`);
    const after = readFileSync(backlog(s));
    expect(after.subarray(0, before.length).equals(before)).toBe(true);
    expect(after.subarray(before.length).toString()).toBe(
      [
        "",
        `- first thing goes on here and after a blank line - a part of it (from ${DEMO})`,
        `- second thing (from ${DEMO})`,
        `- third (from ${DEMO})`,
        "",
      ].join("\n"),
    );
  });

  const left = (many: string) =>
    `note: not moved to the backlog: ${many} of .build/requests/${DEMO}/follow-ups.md (a follow-up starts with "- ")\n`;

  it.each([
    ["plain lines", ["a plain line", "", "another one"], "2 lines", 0],
    ["one plain line", ["a plain line"], "1 line", 0],
    [
      "items and other lines",
      [
        "## Summary",
        "some words",
        "- one",
        "  goes on",
        "",
        "| a | b |",
        "* star",
        "- two",
        "2026. a year",
      ],
      "4 lines",
      2,
    ],
    ["an empty item with its text below", ["-", "the text"], "2 lines", 0],
    ["a comment that is not closed", ["<!-- open", "text"], "2 lines", 0],
    ["text beside a comment", ["<!-- a --> text <!-- b -->"], "1 line", 0],
  ])("says how many lines it left for %s, also when run again", async (_, text, many, moved) => {
    const s = await stubbed({ "follow-ups.md": `${text.join("\n")}\n` });
    const note = left(many);
    for (const added of [moved, 0]) {
      const run = await s.run(FINISH);
      expect([run.code, run.err]).toEqual([0, note]);
      expect(lines(run.out)).toEqual([
        `OK ${DEMO} closed; ${added} follow-up${added === 1 ? "" : "s"} moved to the backlog`,
      ]);
    }
  });

  it("has no note for headings, comments, empty lines and items alone", async () => {
    const s = await stubbed({
      "follow-ups.md": [
        "# Follow-ups",
        "",
        "<!-- How to use:",
        "one line each. -->",
        "## Later",
        "<!-- a --> <!-- b -->",
        "- one",
        "",
      ].join("\r\n"),
    });
    const run = await s.run(FINISH);
    expect([run.code, run.err]).toEqual([0, ""]);
  });

  it("has no note for --handover, which moves none", async () => {
    const s = await stubbed({ "follow-ups.md": "a plain line\n" });
    expect((await s.run([...FINISH, "--handover"])).err).toBe("");
  });

  it("works without follow-ups and without a backlog", async () => {
    const s = await stubbed();
    const run = await s.run(FINISH);
    expect([run.code, run.err]).toEqual([0, ""]);
    expect(backlogText(s)).toBeNull();
  });

  it.each([
    [
      [],
      `FAILED ${DEMO} is closed, but the follow-ups were not moved to the backlog; run the same command again (`,
    ],
    [
      ["--milestone"],
      `FAILED ${DEMO} is ready for the next milestone, but the follow-ups were not moved to the backlog; finish moves them at the end (`,
    ],
  ])("says the follow-ups were not moved when the backlog fails, with %j", async (flags, start) => {
    const s = await stubbed({ "follow-ups.md": "- one\n" });
    mkdirSync(backlog(s), { recursive: true });
    const run = await s.run([...FINISH, ...flags]);
    expect(run.code).toBe(1);
    expect(last(run.out).slice(0, start.length)).toBe(start);
  });

  it("still sets the issue when the backlog fails, and names both when Linear fails too", async () => {
    const s = await stubbed({ "follow-ups.md": "- one\n", issue: "ACME-14\n" }, { linear: true });
    mkdirSync(backlog(s), { recursive: true });
    expect((await s.run(FINISH)).code).toBe(1);
    expect(stateName(s)).toBe("Done");

    setState(s, "In Review");
    put(s.request(DEMO), { issue: "ACME-14\n" });
    s.fake?.fail({ kind: "forbidden", times: 1000 });
    const run = await s.run(FINISH);
    expect(last(run.out)).toContain("the follow-ups were not moved");
    expect(run.err).toContain("ACME-14 was not set to Done; run the same command again");
  });

  it.each(["In Progress", "In Review"])("sets an issue that is %s to Done", async (from) => {
    const s = await stubbed({ issue: "ACME-14\n" }, { linear: true });
    setState(s, from);
    const run = await s.run(FINISH);
    expect(last(run.out)).toBe(
      `OK ${DEMO} closed; 0 follow-ups moved to the backlog; ACME-14 is Done`,
    );
    expect(stateName(s)).toBe("Done");
  });

  it("leaves an issue that someone moved, notes why and answers OK", async () => {
    const s = await stubbed({ issue: "ACME-14\n" }, { linear: true });
    setState(s, "Todo");
    const run = await s.run(FINISH);
    expect([run.code, last(run.out)]).toEqual([
      0,
      `OK ${DEMO} closed; 0 follow-ups moved to the backlog`,
    ]);
    expect(run.err).toContain(
      "REFUSED ACME-14 is Todo, not In Review or In Progress; nothing was changed\n",
    );
    expect(stateName(s)).toBe("Todo");
  });

  it.each([
    ["REFUSED pr_not_into_main", []],
    ["REFUSED pr_not_into_main", ["--milestone"]],
    ["REFUSED no_pr_base", []],
    ["REFUSED unmerged_commits", []],
    ["REFUSED unmerged_commits", ["--no-pr"]],
  ])("answers %s %j uncut with an id of 50 characters, in its own words", async (result, flags) => {
    const s = await stubbed();
    expect(LONG).toHaveLength(50);
    s.writeRequest(LONG);
    const answer = {
      out: `RESULT ${LONG} ${result}\n`,
      err: "use request.sh --abandon\n",
      code: 1,
    };
    s.answers("close", answer);
    s.answers("next", answer);
    const run = await s.run(["finish", LONG, ...flags]);
    expect(run.code).toBe(1);
    const line = last(run.out);
    expect(line).toContain(LONG);
    expect(line).not.toContain("…");
    expect(line.length).toBeLessThanOrEqual(200);
    expect(run.out + run.err).not.toMatch(/--abandon|request\.sh/);
  });

  /** An issue that is In Review, and a request that names it. */
  const linked = async (files: Record<string, string> = {}) =>
    stubbed({ issue: "ACME-14\n", ...files }, { linear: true });
  const finishedRun = async (s: Sandbox, args: string[] = FINISH) => {
    const run = await s.run(args);
    expect(run.code, run.out + run.err).toBe(0);
    return run;
  };
  /** The run before this one closed the request and then could not reach Linear. */
  async function failedFirst(s: Sandbox): Promise<void> {
    s.fake?.fail({ kind: "forbidden", times: 1 });
    expect((await s.run(FINISH)).code).toBe(1);
    expect(issueFile(s)).toBe("ACME-14\n");
    // request.sh closed it; the stub does not write that.
    s.writeRequest(DEMO, { status: "done" });
  }
  const sent = (s: Sandbox) => s.fake?.requests.length ?? 0;

  it("leaves an issue that was opened again after it finished, and asks Linear nothing", async () => {
    const s = await linked();
    await finishedRun(s);
    expect(stateName(s)).toBe("Done");
    setState(s, "In Progress");
    const before = sent(s);
    const run = await finishedRun(s);
    expect(run.err).toBe(DEALT);
    expect(last(run.out)).toBe(`OK ${DEMO} closed; 0 follow-ups moved to the backlog`);
    expect([stateName(s), sent(s)]).toEqual(["In Progress", before]);
    expect(issueFile(s)).toBe("ACME-14\nfinished\n");
  });

  it("also counts a refusal about the issue as dealt with", async () => {
    const s = await linked();
    setState(s, "Todo");
    await finishedRun(s);
    expect(issueFile(s)).toBe("ACME-14\nfinished\n");
    setState(s, "In Progress");
    expect((await finishedRun(s)).err).toBe(DEALT);
    expect(stateName(s)).toBe("In Progress");
  });

  it("adds its line below an issue id that has no line break", async () => {
    const s = await linked({ issue: "ACME-14" });
    await finishedRun(s);
    expect(issueFile(s)).toBe("ACME-14\nfinished\n");
  });

  it("says so when the line cannot be written, and is still OK", async () => {
    const s = await linked();
    const file = join(s.request(DEMO), "issue");
    chmodSync(file, 0o400);
    const run = await finishedRun(s);
    expect(run.err).toContain("note: it was not written down that ACME-14 was dealt with");
    expect(stateName(s)).toBe("Done");
  });

  it("does not move an issue that another open request names, and names that request", async () => {
    const s = await linked();
    const other = "20260104-other";
    s.writeRequest(other, {}, { issue: "acme-14\n" });
    const run = await finishedRun(s);
    expect(run.err).toBe(
      `note: ACME-14 is unchanged in Linear: the open request ${other} names it too\n`,
    );
    expect([stateName(s), sent(s)]).toEqual(["In Review", 0]);
    expect(issueFile(s)).toBe("ACME-14\n");
    // Once that one is closed, the same command sets it.
    s.writeRequest(other, { status: "cancelled" });
    expect(last((await finishedRun(s)).out)).toContain("ACME-14 is Done");
  });

  it("leaves an issue that another person holds when the request was closed already", async () => {
    const s = await linked();
    await failedFirst(s);
    setState(s, "In Progress");
    issue(s).assigneeId = uid(2, 3);
    const run = await finishedRun(s);
    expect(run.err).toContain("REFUSED ACME-14 is assigned to grace; nothing was changed\n");
    expect([stateName(s), issue(s).assigneeId]).toEqual(["In Progress", uid(2, 3)]);
    expect(issueFile(s)).toBe("ACME-14\nfinished\n");
  });

  it("sets Done when run again after a failure and nobody else holds the issue", async () => {
    const s = await linked();
    await failedFirst(s);
    expect(last((await finishedRun(s)).out)).toContain("ACME-14 is Done");
    expect(issueFile(s)).toBe("ACME-14\nfinished\n");
  });

  it("sets Done in the first run also when another person holds the issue", async () => {
    const s = await linked();
    issue(s).assigneeId = uid(2, 3);
    expect(last((await finishedRun(s)).out)).toContain("ACME-14 is Done");
    expect([stateName(s), issue(s).assigneeId]).toEqual(["Done", uid(2, 3)]);
  });

  it("sets Done when the remembered ids are those of a state that was replaced", async () => {
    const s = await linked();
    // A first change by another request leaves the ids of the states remembered.
    await finishedRun(s);
    const old = s.world.states.find((x) => x.name === "In Review") as { id: string };
    const replaced = { ...old, id: uid(3, 90) };
    s.world.states.splice(s.world.states.indexOf(old as never), 1, replaced as never);
    issue(s).stateId = replaced.id;
    put(s.request(DEMO), { issue: "ACME-14\n" });
    const run = await finishedRun(s);
    expect([run.err, stateName(s)]).toEqual(["", "Done"]);
    expect(issueFile(s)).toBe("ACME-14\nfinished\n");
  });

  it("asks Linear nothing for a request without an issue", async () => {
    const s = await stubbed({}, { linear: true });
    const run = await s.run(FINISH);
    expect([run.code, run.err]).toEqual([0, ""]);
    expect(s.fake?.requests).toEqual([]);
  });

  it("names only task branches that are still here, and removes none", async () => {
    const row = (task: string, status: string, branch: string) =>
      `| ${task} | a title | G1 | ${status} | 1 | ${branch} |`;
    const s = await stubbed({
      "board.md": [
        "| Task | Title | Group | Status | Rounds | Branch |",
        "|---|---|---|---|---|---|",
        row("T1", "merged", "task-a"),
        row("T2", "failed", "`task-b`"),
        row("T3", "todo", "-"),
        row("T4", "merged", "main"),
        row("T5", "merged", BRANCH),
        row("T6", "merged", "gone"),
        row("T7", "merged", "task-a~0"),
        row("T8", "merged", "a-tag"),
        row("T9", "merged", "--all"),
      ].join("\n"),
    });
    for (const name of ["task-a", "task-b", BRANCH]) await s.git("branch", name);
    await s.git("tag", "a-tag");
    // `git branch` refuses such a name; a ref can still be written.
    await s.git("update-ref", "refs/heads/--all", "HEAD");
    const run = await s.run(FINISH);
    expect(lines(run.out).slice(0, -1)).toEqual([
      `left over: task-a (T1, merged); look at it, then: request.sh cleanup ${DEMO} task-a`,
      `left over: task-b (T2, failed); look at it, then: request.sh cleanup ${DEMO} task-b`,
    ]);
    expect(await s.git("branch", "--list", "task-*")).toMatch(/task-a[\s\S]*task-b/);
  });

  it.each([
    ["a semicolon", "task;touch-x"],
    ["a command substitution", "task$(touch-x)"],
    ["a backtick", "task`touch-x`"],
    ["a single quote", "task'x"],
    ["a double quote", 'task"x'],
  ])("names a branch with %s and prints no command for it", async (_, name) => {
    const s = await stubbed({
      "board.md": `| Task | Status | Branch |\n|---|---|---|\n| T1 | merged | ${name} |\n| T2 | merged | ok/a.b_c-1 |\n`,
    });
    await s.git("branch", name);
    await s.git("branch", "ok/a.b_c-1");
    const out = lines((await s.run(FINISH)).out);
    expect(out.slice(0, -1)).toEqual([
      `left over: ${name} (T1, merged); its name has unusual characters, look at it by hand`,
      `left over: ok/a.b_c-1 (T2, merged); look at it, then: request.sh cleanup ${DEMO} ok/a.b_c-1`,
    ]);
  });

  it("lists at most 20 leftovers and says how many more there are", async () => {
    const names = Array.from({ length: 23 }, (_, i) => `task-${i + 10}`);
    const s = await stubbed({
      "board.md": `| Task | Status | Branch |\n|---|---|---|\n${names.map((n) => `| T1 | merged | ${n} |`).join("\n")}\n`,
    });
    for (const name of names) await s.git("branch", name);
    const out = lines((await s.run(FINISH)).out);
    expect(out).toHaveLength(22);
    expect(out[20]).toBe("... and 3 more left over");
  });

  it("still answers OK when the board cannot be read", async () => {
    const s = await stubbed();
    mkdirSync(join(s.request(DEMO), "board.md"));
    const run = await s.run(FINISH);
    expect(run.code).toBe(0);
    expect(run.err).toMatch(/^note: left over branches were not looked for: /);
  });
});
