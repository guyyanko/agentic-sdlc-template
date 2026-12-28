import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TITLE } from "../../../../scripts/devflow/flow/publish.ts";
import {
  cleanup,
  DEMO,
  exec,
  KEY,
  PR_URL,
  put,
  readyRequest,
  type Sandbox,
  sandbox,
  wrapper,
} from "./helpers.ts";

vi.setConfig({ testTimeout: 180_000 });
afterEach(cleanup);

const TITLE_TEXT = "feat(web): add a";
const lines = (text: string) => text.split("\n").slice(0, -1);
const CHECK = ["publish", DEMO, "--check"];
const PUBLISH = ["publish", DEMO, "--title", TITLE_TEXT];
const READY = `OK ${DEMO} is ready to publish\n`;
const PR_OK = `OK ${DEMO} pull request ${PR_URL}`;

const ROW = (task: string, status: string, title = "add a") =>
  `| ${task} | ${title} | G1 | ${status} | 1 | b |`;
const BOARD = (...rows: string[]) =>
  [
    `# Board: ${DEMO}`,
    "",
    "| Task | Title | Group | Status | Rounds | Branch |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
// Joined, so that this file holds no text shaped like a key.
const SHAPED = ["lin", "api", "madeUpForATest123"].join("_");
const PR = (text = "## Summary\nAdds a.\n") => `${text}\nRequest: ${DEMO}\n`;

type Files = Record<string, string | null>;
const FILES: Record<string, string> = {
  "board.md": BOARD(ROW("T1", "merged")),
  "verify.md": "## Summary\nVerify: pass\n",
  "pr.md": PR(),
  log: "2026-01-05T08:00:00Z new\n",
};
/** The files that must name the commit they checked. */
const CHECKED = /^(?:verify|gate-.*)\.md$/i;
const COMMIT = (sha: string) => `Commit: ${sha}\n`;

/** A ready small request written by hand on its branch, with a request.sh that only records. */
async function project(
  files: Files = {},
  meta: Record<string, string> = {},
  o: { linear?: boolean; origin?: boolean } = {},
) {
  const s = await sandbox({ stubRequest: true, ...o });
  await s.git("switch", "-q", "-c", `build/${DEMO}`);
  for (const task of ["T1", "T3"]) {
    await s.git("commit", "-q", "--allow-empty", "-m", `feat(web): add a [${task}]`);
  }
  const head = await s.git("rev-parse", "HEAD");
  // A file that says nothing of a commit gets the line for HEAD, above all that it says.
  const all = Object.entries({ ...FILES, ...files }).flatMap(([name, text]) => {
    if (text === null) return [];
    const stamp = CHECKED.test(name) && !/commit:/i.test(text);
    return [[name, stamp ? `${COMMIT(head)}${text}` : text]];
  });
  s.writeRequest(DEMO, meta, Object.fromEntries(all));
  s.answers("pr", { out: `RESULT ${DEMO} PR_OPEN ${PR_URL}\n` });
  s.answers("overlap", { out: "RESULT overlap OK branches=0 shared=0\n" });
  return s;
}

/** Writes verify.md as a Verify of what HEAD is now would. */
async function verifyHead(s: Sandbox) {
  const head = await s.git("rev-parse", "HEAD");
  put(s.request(DEMO), { "verify.md": `${FILES["verify.md"]}${COMMIT(head)}` });
}

/** Refused for exactly these reasons, and nothing was asked of request.sh or gh. */
async function expectNotReady(s: Sandbox, reasons: string[], args: string[] = CHECK) {
  const run = await s.run(args);
  expect(run.code, run.out + run.err).toBe(1);
  expect(lines(run.err)).toEqual(reasons);
  expect(run.out).toBe(`REFUSED ${DEMO} is not ready: ${reasons[0]}\n`);
  expect(s.requestCalls()).toEqual([]);
  expect(s.ghCalls()).toBe("");
}

async function expectReady(s: Sandbox, args: string[] = CHECK) {
  const run = await s.run(args);
  expect(run).toEqual({ code: 0, out: READY, err: "" });
}

describe("publish: the arguments", () => {
  it.each([
    ["no --title and no --check", [DEMO], "publish needs --title"],
    ["--title without a value", [DEMO, "--title"], "--title needs a value"],
    ["--milestone without a value", [DEMO, "--check", "--milestone"], "--milestone needs a value"],
    ["--title with --check", [DEMO, "--check", "--title", "feat: a"], "--check takes no --title"],
    ["a title without a type", [DEMO, "--title", "add a"], "the title is one line"],
    ["an unknown type", [DEMO, "--title", "feature: a"], "the title is one line"],
    ["a capital in the scope", [DEMO, "--title", "feat(Web): a"], "the title is one line"],
    ["a type without text", [DEMO, "--title", "feat: "], "the title is one line"],
    ["a title of two lines", [DEMO, "--title", "feat: a\nb"], "the title is one line"],
    ["a milestone without M", [DEMO, "--check", "--milestone", "1"], "--milestone is M and"],
    ["a milestone without digits", [DEMO, "--check", "--milestone", "M"], "--milestone is M and"],
    ["a path as milestone", [DEMO, "--check", "--milestone", "M1/.."], "--milestone is M and"],
    ["an unknown option", [DEMO, "--check", "--force"], "publish does not know --force"],
    ["an option twice", [DEMO, "--check", "--check"], "--check is there twice"],
    ["two ids", [DEMO, DEMO, "--check"], "publish takes one request id"],
    ["no id", ["--check"], "a request id is a date and a slug"],
    ["a path as id", ["../x", "--check"], "a request id is a date and a slug"],
    ["--milestone on a small request", [DEMO, "--check", "--milestone", "M1"], "for a large"],
  ])("exits 2 for %s", async (_, args, why) => {
    const s = await project();
    const run = await s.run(["publish", ...args]);
    expect(run.code, run.out + run.err).toBe(2);
    expect(run.err).toContain(why);
    expect(run.out).toBe("");
    expect(s.requestCalls()).toEqual([]);
  });

  it("exits 2 for a key-shaped title and does not quote it", async () => {
    const s = await project();
    const run = await s.run(["publish", DEMO, "--title", `feat: ${SHAPED}`]);
    expect(run.code).toBe(2);
    expect(run.err).toContain("the title holds a Linear key or text like one");
    expect(run.out + run.err).not.toContain(SHAPED);
    expect(s.requestCalls()).toEqual([]);
  });

  it("exits 2 for a large request without --milestone", async () => {
    const s = await project({}, { size: "large" });
    const run = await s.run(CHECK);
    expect(run.code).toBe(2);
    expect(run.err).toContain("a large request needs --milestone M<n>");
  });

  it("refuses a title with a key-shaped text split by an invisible character", async () => {
    const s = await project();
    const split = `${SHAPED.slice(0, 8)}\u200b${SHAPED.slice(8)}`;
    const run = await s.run(["publish", DEMO, "--title", `feat: ${split}`]);
    expect(run.code).not.toBe(0);
    expect(run.err).toContain("the title holds a Linear key or text like one");
    expect(s.requestCalls()).toEqual([]);
  });

  it("refuses a request that is not in this checkout", async () => {
    const s = await project();
    const run = await s.run(["publish", "20260105-other", "--check"]);
    expect(run).toMatchObject({
      code: 1,
      out: "REFUSED no request 20260105-other in this checkout\n",
    });
  });

  it("uses the title pattern of request.sh", () => {
    const script = readFileSync(
      join(import.meta.dirname, "../../../../scripts/team/request.sh"),
      "utf8",
    );
    const bash = /^TITLE_RE='(.*)'$/m.exec(script)?.[1];
    expect(TITLE.source.replaceAll("\\/", "/")).toBe(bash);
  });
});

describe("publish --check: each reason on its own", () => {
  it("is OK for the ready request that the other cases change (control)", async () => {
    await expectReady(await project());
  });

  it("refuses when the request branch is not checked out", async () => {
    const s = await project();
    await s.git("switch", "-q", "main");
    await expectNotReady(s, [`build/${DEMO} is not checked out`]);
  });

  it("refuses when no branch is checked out", async () => {
    const s = await project();
    await s.git("switch", "-q", "--detach");
    await expectNotReady(s, [`build/${DEMO} is not checked out`]);
  });

  it("refuses with uncommitted work", async () => {
    const s = await project();
    put(s.cwd, { "new.txt": "x\n" });
    await expectNotReady(s, ["there is uncommitted work"]);
  });

  it("fails when git status does not work, and does not call that ready", async () => {
    const s = await project();
    writeFileSync(join(s.cwd, ".git/index"), "not an index");
    const run = await s.run(CHECK);
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/^FAILED git status failed: /);
  });

  const NOT_MERGED = (task: string, status: string) => `task ${task} is ${status}, not merged`;
  const cases: [string, Files, Record<string, string>, string[]][] = [
    ["a spike", {}, { kind: "spike" }, ["a spike ends with: devflow finish ID --no-pr"]],
    ["a kind that is not one", {}, { kind: "" }, ["meta has no known kind"]],
    ["a size that is not one", {}, { size: "huge" }, ["meta has no known size"]],
    [
      "a closed request",
      {},
      { status: "handed_over" },
      ["the request is closed: its status is handed_over"],
    ],
    [
      "a task that is not merged",
      { "board.md": BOARD(ROW("T1", "merged"), ROW("T2", "dev")) },
      {},
      [NOT_MERGED("T2", "dev")],
    ],
    [
      "several tasks that are not merged",
      { "board.md": BOARD(ROW("T1", "review"), ROW("T2", "todo")) },
      {},
      [NOT_MERGED("T1", "review"), NOT_MERGED("T2", "todo")],
    ],
    [
      "a status that only begins like merged",
      { "board.md": BOARD(ROW("T1", "merged?")) },
      {},
      [NOT_MERGED("T1", "merged?")],
    ],
    [
      "an empty status",
      { "board.md": BOARD(ROW("T1", "")) },
      {},
      [NOT_MERGED("T1", "without a status")],
    ],
    [
      "a row without a task id",
      { "board.md": BOARD(ROW("T1", "merged"), ROW("", "dev")) },
      {},
      [NOT_MERGED("a row without a task id", "dev")],
    ],
    [
      "a row that is cut short",
      { "board.md": BOARD(ROW("T1", "merged"), "| T2 |") },
      {},
      [NOT_MERGED("T2", "without a status")],
    ],
    [
      "a table without a Status column",
      { "board.md": "| Task | Title |\n|---|---|\n| T1 | a |\n" },
      {},
      [NOT_MERGED("T1", "without a status")],
    ],
    [
      "a title that only speaks of replaced things",
      {
        "board.md": BOARD(ROW("T1", "dev", "show what was replaced")),
      },
      {},
      [NOT_MERGED("T1", "dev")],
    ],
    [
      "a row after a blank line",
      { "board.md": `${BOARD(ROW("T1", "merged"))}\n${ROW("T2", "dev")}\n` },
      {},
      ["board.md has a row for T2 outside its task table"],
    ],
    [
      "a row without its first pipe",
      {
        "board.md": BOARD(ROW("T1", "merged"), "T2 | b | G1 | dev | 1 | b |"),
      },
      {},
      ["board.md has a row for T2 outside its task table"],
    ],
    [
      "a second task table",
      {
        "board.md": `${BOARD(ROW("T1", "merged"))}\n## Fixes\n\n${BOARD(ROW("T9", "dev"))}`,
      },
      {},
      ["board.md has a row for T9 outside its task table"],
    ],
    ["a board without a task table", { "board.md": "# Board\n" }, {}, ["board.md has no task"]],
    ["a table without rows", { "board.md": BOARD() }, {}, ["board.md has no task"]],
    [
      "only replaced tasks",
      { "board.md": BOARD(ROW("T1", "replaced")) },
      {},
      ["board.md has no task"],
    ],
    ["no board", { "board.md": null }, {}, ["board.md has no task"]],
    ["no verify.md", { "verify.md": null }, {}, ["verify.md is missing"]],
    [
      "a failed Verify",
      { "verify.md": "## Summary\nVerify: fail\n" },
      {},
      ['verify.md says "Verify: fail", not "Verify: pass"'],
    ],
    [
      "a fail before a pass",
      { "verify.md": "Verify: fail\nVerify: pass\n" },
      {},
      ['verify.md says "Verify: fail", not "Verify: pass"'],
    ],
    [
      "a fail in bold before a pass",
      { "verify.md": "**Verify: fail**\nVerify: pass\n" },
      {},
      ['verify.md says "**Verify: fail**", not "Verify: pass"'],
    ],
    [
      "a Verify with words after pass",
      { "verify.md": "Verify: pass except e2e\n" },
      {},
      ['verify.md says "Verify: pass except e2e", not "Verify: pass"'],
    ],
    [
      "a Verify file without a result",
      { "verify.md": "## Summary\nAll went well.\n" },
      {},
      ['verify.md has no "Verify: pass" line'],
    ],
    [
      "a failed walk",
      { "walk.md": "## Summary\nProduct walk: fail\n" },
      {},
      ['walk.md says "Product walk: fail", not "Product walk: pass"'],
    ],
    [
      "a walk without a result",
      { "walk.md": "## Summary\nlooked at it\n" },
      {},
      ['walk.md has no "Product walk: pass" line'],
    ],
    ["an empty walk", { "walk.md": "" }, {}, ['walk.md has no "Product walk: pass" line']],
    [
      "a key-shaped text in pr.md",
      { "pr.md": PR(`the key ${SHAPED}\n`) },
      {},
      ["pr.md holds a Linear key or text like one"],
    ],
    [
      "a key-shaped text split by a colour code in pr.md",
      { "pr.md": PR(`${SHAPED.slice(0, 8)}\x1b[31m${SHAPED.slice(8)}\n`) },
      {},
      ["pr.md holds a Linear key or text like one"],
    ],
    [
      "a key-shaped text inside a terminal link in pr.md",
      { "pr.md": PR(`\x1b]8;;https://example.com/?k=${SHAPED}\x1b\\docs\x1b]8;;\x1b\\\n`) },
      {},
      ["pr.md holds a Linear key or text like one"],
    ],
    [
      "a key-shaped text in code in pr.md",
      { "pr.md": PR(`\`\`\`\n${SHAPED}\n\`\`\`\n`) },
      {},
      ["pr.md holds a Linear key or text like one"],
    ],
    [
      "a slot wrapped over two lines",
      { "pr.md": PR("<At most 6 lines,\nplain language>\n") },
      {},
      ["pr.md still holds template text: <At most 6 lines, plain language>"],
    ],
    [
      "a slot wrapped between two words",
      { "pr.md": PR("<one\nline>\n") },
      {},
      ["pr.md still holds template text: <one line>"],
    ],
    [
      "a fail after the pass",
      { "verify.md": "Verify: pass\n\n## Round 2\n- **Verify: FAIL** after the fix\n" },
      {},
      ['verify.md also says "- **Verify: FAIL** after the fix"'],
    ],
    [
      "a fail in bold after the colon, after a pass",
      { "verify.md": "Verify: pass\n\nVerify: **fail**\n" },
      {},
      ['verify.md also says "Verify: **fail**"'],
    ],
    [
      "a fail in a comment on one line",
      { "verify.md": "Verify: pass\n<!-- Verify: fail -->\n" },
      {},
      ['verify.md also says "Verify: fail -->"'],
    ],
    [
      "a fail in a comment",
      { "verify.md": "Verify: pass\n<!--\nVerify: fail\n-->\n" },
      {},
      ['verify.md also says "Verify: fail"'],
    ],
    [
      "a fail after a fence that is not closed",
      { "verify.md": "Verify: pass\n```\nVerify: fail\n" },
      {},
      ['verify.md also says "Verify: fail"'],
    ],
    ...(
      [
        ["a fence", "```\nVerify: pass\n```\n"],
        ["a fence that is not closed", "```\nVerify: pass\n"],
        ["a comment", "<!--\nVerify: pass\n-->\n"],
        ["a comment that is not closed", "<!--\nVerify: pass\n"],
        ["an indented block", "Example:\n\n    Verify: pass\n"],
      ] as const
    ).map(([where, text]): [string, Files, Record<string, string>, string[]] => [
      `a pass that stands only in ${where}`,
      { "verify.md": text },
      {},
      ['verify.md has no "Verify: pass" line'],
    ]),
    [
      "a brief without a row",
      { "tasks/T1.md": "a", "tasks/T2.md": "b", "tasks/WP-1-T3.md": "c", "tasks/notes.md": "d" },
      {},
      [
        "tasks/T2.md has no row for T2 in board.md",
        "tasks/WP-1-T3.md has no row for WP-1-T3 in board.md",
      ],
    ],
    ["no pr.md", { "pr.md": null }, {}, ["pr.md is missing"]],
    ["an empty pr.md", { "pr.md": " \n\n" }, {}, ["pr.md is empty"]],
    [
      "text after the Request line",
      { "pr.md": `${PR()}and more\n` },
      {},
      [`the last line of pr.md is not "Request: ${DEMO}"`],
    ],
    [
      "another request's id",
      { "pr.md": "Request: 20260105-other\n" },
      {},
      [`the last line of pr.md is not "Request: ${DEMO}"`],
    ],
    [
      "a slot with a space",
      { "pr.md": PR("- <area>: <one line>\n") },
      {},
      ["pr.md still holds template text: <one line>"],
    ],
    [
      "a slot with a bar",
      { "pr.md": PR("<None|why>\n") },
      {},
      ["pr.md still holds template text: <None|why>"],
    ],
    [
      "an HTML comment",
      { "pr.md": PR("<!-- how to use -->\n") },
      {},
      ["pr.md still holds an HTML comment"],
    ],
    [
      "a comment that is not closed",
      { "pr.md": PR("<!-- left\n") },
      {},
      ["pr.md still holds an HTML comment"],
    ],
    [
      "a slot after a fence that is not closed",
      { "pr.md": PR("```\n<one line>\n") },
      {},
      ["pr.md still holds template text: <one line>"],
    ],
    [
      "a slot between two inline codes",
      { "pr.md": PR("`a` <one line> `b`\n") },
      {},
      ["pr.md still holds template text: <one line>"],
    ],
  ];
  it.each(cases)("refuses %s", async (_, files, meta, reasons) => {
    await expectNotReady(await project(files, meta), reasons);
  });

  it.each(["board.md", "verify.md", "walk.md", "pr.md"])(
    "refuses when %s cannot be read",
    async (name) => {
      const s = await project({ [name]: null });
      mkdirSync(join(s.request(DEMO), name));
      await expectNotReady(s, [`${name} cannot be read`]);
    },
  );

  it.each([
    ["a replaced status", ROW("T2", "replaced by T3")],
    ["a title that says it was replaced by a task", ROW("T2", "failed", "a, replaced by T3")],
    ["a title marked (replaced)", ROW("T2", "blocked", "a (replaced)")],
    ["a title that begins with replaced", ROW("T2", "todo", "~~replaced~~ a")],
  ])("does not count a row with %s", async (_, row) => {
    await expectReady(await project({ "board.md": BOARD(row, ROW("T3", "merged")) }));
  });

  it.each<[string, Files]>([
    ["a walk that passed", { "walk.md": "## Summary\nProduct walk: pass\n" }],
    [
      "slots inside code",
      { "pr.md": PR("`<one line>` and ``<a|b>``\n```md\n<!-- x -->\n<a b>\n```\n") },
    ],
    ["a tilde fence", { "pr.md": PR("~~~\n<a b>\n~~~\n") }],
    ["angle brackets without a space or a bar", { "pr.md": PR("<https://example.com> a<b>\n") }],
    ["briefs that each have a row", { "tasks/T1.md": "a" }],
    [
      "a comparison and a slot broken by a blank line",
      { "pr.md": PR("a < 5 and b > 3\n<a\n\nb>\n") },
    ],
    ["Windows line ends", { "verify.md": "## Summary\r\nVerify: pass\r\n" }],
  ])("accepts %s", async (_, files) => {
    await expectReady(await project(files));
  });

  it("names every reason at once, the first in the answer", async () => {
    const s = await project(
      {
        "board.md": BOARD(ROW("T1", "dev")),
        "verify.md": null,
        "walk.md": "Product walk: fail\n",
        "pr.md": "<a b>\n<!-- c -->\n",
      },
      { kind: "spike" },
    );
    await s.git("switch", "-q", "main");
    put(s.cwd, { "new.txt": "x\n" });
    await expectNotReady(s, [
      `build/${DEMO} is not checked out`,
      "there is uncommitted work",
      "a spike ends with: devflow finish ID --no-pr",
      "task T1 is dev, not merged",
      "verify.md is missing",
      'walk.md says "Product walk: fail", not "Product walk: pass"',
      `the last line of pr.md is not "Request: ${DEMO}"`,
      "pr.md still holds template text: <a b>",
      "pr.md still holds an HTML comment",
    ]);
  });

  it("refuses the same way without --check, before request.sh is run", async () => {
    const s = await project({ "verify.md": null });
    await expectNotReady(s, ["verify.md is missing"], PUBLISH);
  });

  it("asks a medium request for tasks and Verify too", async () => {
    const s = await project({ "verify.md": null }, { size: "medium" });
    await expectNotReady(s, ["verify.md is missing"]);
  });
});

describe("publish --check: a Verify older than the last merged task", () => {
  const MERGE = (time: string, task: string) => `${time} integrate ${task} merged abc123\n`;
  const LOG = `${MERGE("2026-01-05T10:00:00Z", "T1")}${MERGE("2026-01-05T12:00:00Z", "T2")}2026-01-05T13:00:00Z integrate T3 check_skipped abc\n`;
  async function dated(time: string, log: string = LOG) {
    const s = await project({ log });
    const at = new Date(time);
    utimesSync(join(s.request(DEMO), "verify.md"), at, at);
    return s;
  }

  it("refuses a verify.md from before it", async () => {
    await expectNotReady(await dated("2026-01-05T11:59:59Z"), [
      "verify.md is older than the last merged task, T2",
    ]);
  });

  it.each([
    ["written after it", "2026-01-05T12:00:01Z", LOG],
    ["written in the same second", "2026-01-05T12:00:00Z", LOG],
    [
      "of a request whose log has no merged task",
      "2020-01-01T00:00:00Z",
      "2026-01-05T10:00:00Z new\n",
    ],
  ])("accepts a verify.md %s", async (_, time, log) => {
    await expectReady(await dated(time, log));
  });

  it("refuses when the log does not say when the task was merged", async () => {
    const s = await dated("2026-01-06T00:00:00Z", MERGE("yesterday", "T2"));
    await expectNotReady(s, ["log does not say when T2 was merged"]);
  });

  it("refuses when the log cannot be read", async () => {
    const s = await project({ log: null });
    mkdirSync(join(s.request(DEMO), "log"));
    await expectNotReady(s, ["log cannot be read"]);
  });

  it("refuses when tasks/ cannot be read", async () => {
    const s = await project({ tasks: "not a folder" });
    await expectNotReady(s, ["tasks/ cannot be read"]);
  });

  const NEXT = (time: string) => `${time} next: build/x restarted from origin/main; old tip abc\n`;

  it("refuses a verify.md from before the last next, and accepts one from after it", async () => {
    const log = `${MERGE("2026-01-05T10:00:00Z", "T1")}${NEXT("2026-01-05T12:00:00Z")}`;
    await expectNotReady(await dated("2026-01-05T11:00:00Z", log), [
      "verify.md is older than the start of this milestone",
    ]);
    await expectReady(await dated("2026-01-05T12:00:01Z", log));
  });
});

describe("publish --check: the gate of a large request", () => {
  const M1 = [...CHECK, "--milestone", "M1"];
  const large = (files: Files) =>
    project(
      { "board.md": BOARD(ROW("T9", "todo")), "verify.md": null, ...files },
      { size: "large" },
    );
  const gate = (k: string, result: string) => ({
    [`gate-M1-result-r${k}.md`]: `## Summary\nGate M1: ${result}\n`,
  });

  it("is OK with a passed gate, whatever the tasks and verify.md say", async () => {
    await expectReady(await large(gate("1", "pass")), M1);
  });

  it("takes the highest run as a number: r10 after r9", async () => {
    await expectReady(await large({ ...gate("9", "fail"), ...gate("10", "pass") }), M1);
  });

  it("refuses when r10 failed and r9 passed", async () => {
    const s = await large({ ...gate("9", "pass"), ...gate("10", "fail") });
    await expectNotReady(
      s,
      ['gate-M1-result-r10.md says "Gate M1: fail", not "Gate M1: pass"'],
      M1,
    );
  });

  it.each<[string, Files, string]>([
    ["no result", {}, "gate-M1-result-r<k>.md is missing"],
    [
      "only the result of M10",
      { "gate-M10-result-r1.md": "Gate M10: pass\n" },
      "gate-M1-result-r<k>.md is missing",
    ],
    [
      "a result of another milestone inside",
      { "gate-M1-result-r1.md": "Gate M2: pass\n" },
      'gate-M1-result-r1.md says "Gate M2: pass", not "Gate M1: pass"',
    ],
    [
      "a fail before a pass",
      { "gate-M1-result-r1.md": "Gate M1: fail\nGate M1: pass\n" },
      'gate-M1-result-r1.md says "Gate M1: fail", not "Gate M1: pass"',
    ],
    [
      "a result without a verdict",
      { "gate-M1-result-r1.md": "## Summary\n" },
      'gate-M1-result-r1.md has no "Gate M1: pass" line',
    ],
    [
      "a result file with another name beside a passed one",
      { ...gate("1", "pass"), "gate-M1-result-r2-final.md": "Gate M1: fail\n" },
      "gate-M1-result-r2-final.md is not named gate-M1-result-r<k>.md",
    ],
    [
      "two files of the highest run of which one failed",
      { ...gate("2", "pass"), ...gate("02", "fail") },
      'gate-M1-result-r02.md says "Gate M1: fail", not "Gate M1: pass"',
    ],
  ])("refuses %s", async (_, files, reason) => {
    await expectNotReady(await large(files), [reason], M1);
  });

  it("refuses a failed walk of a large request too", async () => {
    const s = await large({ ...gate("1", "pass"), "walk.md": "Product walk: fail\n" });
    await expectNotReady(s, ['walk.md says "Product walk: fail", not "Product walk: pass"'], M1);
  });
});

describe("publish --check: a gate older than the work", () => {
  const MERGE = (time: string, task: string) => `${time} integrate ${task} merged abc123\n`;
  const NEXT = (time: string) => `${time} next: build/x restarted from origin/main; old tip abc\n`;
  const M1 = [...CHECK, "--milestone", "M1"];
  const OLD = "gate-M1-result-r1.md is older than the last merged task, WP-002-T1";
  const START = "gate-M1-result-r1.md is older than the start of this milestone";

  /** A large request with these gate files, each written at its own time. */
  async function gates(files: Record<string, [string, string]>, log: string) {
    const texts = Object.entries(files).map(([name, [, text]]) => [name, text]);
    const s = await project(
      { "verify.md": null, log, ...Object.fromEntries(texts) },
      { size: "large" },
    );
    for (const [name, [time]] of Object.entries(files)) {
      utimesSync(join(s.request(DEMO), name), new Date(time), new Date(time));
    }
    return s;
  }
  const passed = (time: string): [string, string] => [time, "Gate M1: pass\n"];
  const one = (time: string, log: string) => gates({ "gate-M1-result-r1.md": passed(time) }, log);

  it("refuses a gate from before a later merged task (probe G1)", async () => {
    const s = await one("2026-01-05T09:00:00Z", MERGE("2026-01-06T10:00:00Z", "WP-002-T1"));
    await expectNotReady(s, [OLD], M1);
  });

  it("refuses the gate of M1 when M2's work is merged and its gate failed (probe G2)", async () => {
    const s = await gates(
      {
        "gate-M1-result-r1.md": passed("2026-01-05T11:00:00Z"),
        "gate-M2-result-r1.md": ["2026-01-05T15:00:00Z", "Gate M2: fail\n"],
      },
      `${MERGE("2026-01-05T10:00:00Z", "WP-001-T1")}${NEXT("2026-01-05T12:00:00Z")}${MERGE("2026-01-05T14:00:00Z", "WP-002-T1")}`,
    );
    await expectNotReady(s, [OLD, START], M1);
    await expectNotReady(s, [OLD, START], [...PUBLISH, "--milestone", "M1"]);
  });

  it("refuses the gate of M1 after next, with nothing merged since", async () => {
    const s = await one(
      "2026-01-05T11:00:00Z",
      `${MERGE("2026-01-05T10:00:00Z", "WP-001-T1")}${NEXT("2026-01-05T12:00:00Z")}`,
    );
    await expectNotReady(s, [START], M1);
  });

  it("goes by the last next line, not the first", async () => {
    const s = await one(
      "2026-01-05T11:00:00Z",
      `${NEXT("2026-01-05T09:00:00Z")}${NEXT("2026-01-05T12:00:00Z")}`,
    );
    await expectNotReady(s, [START], M1);
  });

  it.each(["2026-01-05T12:00:00Z", "2026-01-05T13:00:00Z"])(
    "accepts a gate written at %s, not older than the merge and next",
    async (time) => {
      const log = `${NEXT("2026-01-05T11:00:00Z")}${MERGE("2026-01-05T12:00:00Z", "WP-002-T1")}`;
      await expectReady(await one(time, log), M1);
    },
  );

  it("does not ask an older run to be new", async () => {
    const s = await gates(
      {
        "gate-M1-result-r1.md": passed("2026-01-05T09:00:00Z"),
        "gate-M1-result-r2.md": passed("2026-01-05T13:00:00Z"),
      },
      MERGE("2026-01-05T12:00:00Z", "WP-002-T1"),
    );
    await expectReady(s, M1);
  });

  it("asks every file of the highest run to be new", async () => {
    const s = await gates(
      {
        "gate-M1-result-r02.md": passed("2026-01-05T13:00:00Z"),
        "gate-M1-result-r2.md": passed("2026-01-05T09:00:00Z"),
      },
      MERGE("2026-01-05T12:00:00Z", "WP-002-T1"),
    );
    await expectNotReady(
      s,
      ["gate-M1-result-r2.md is older than the last merged task, WP-002-T1"],
      M1,
    );
  });

  it.each([
    ["merge", MERGE("yesterday", "WP-002-T1"), "log does not say when WP-002-T1 was merged"],
    ["next", NEXT("yesterday"), "log does not say when this milestone started"],
  ])("refuses when the time of the %s line cannot be read", async (_, log, reason) => {
    await expectNotReady(await one("2026-01-06T00:00:00Z", log), [reason], M1);
  });

  it("refuses when the log cannot be read", async () => {
    const s = await project(
      { "gate-M1-result-r1.md": "Gate M1: pass\n", log: null },
      { size: "large" },
    );
    mkdirSync(join(s.request(DEMO), "log"));
    await expectNotReady(s, ["log cannot be read"], M1);
  });
});

describe("publish --check: one reader for verify.md, the gate and walk.md", () => {
  const M1 = [...CHECK, "--milestone", "M1"];
  const FILES_OF: {
    name: string;
    pass: string;
    kind: string;
    meta: Record<string, string>;
    args: string[];
  }[] = [
    { name: "verify.md", pass: "Verify: pass", kind: "Verify", meta: {}, args: CHECK },
    {
      name: "gate-M1-result-r1.md",
      pass: "Gate M1: pass",
      kind: "Gate M1",
      meta: { size: "large" },
      args: M1,
    },
    { name: "walk.md", pass: "Product walk: pass", kind: "Product walk", meta: {}, args: CHECK },
  ];

  describe.each(FILES_OF)("$name", ({ name, pass, kind, meta, args }) => {
    const fail = `${kind}: fail`;
    const blocked = `${kind}: blocked`;
    const also = (line: string) => `${name} also says "${line}"`;
    const none = `${name} has no "${pass}" line`;
    const written = (text: string) => project({ [name]: text }, meta);

    it("is ready with one plain pass (control)", async () => {
      await expectReady(await written(`## Summary\n${pass}\n`), args);
    });

    it.each([
      [
        "a pass in a comment above a fail",
        `<!--\n${pass}\n-->\n${fail}\n`,
        `${name} says "${fail}", not "${pass}"`,
      ],
      ["a pass above a later fail", `${pass}\n\n## Round 2\n${fail}\n`, also(fail)],
      ["a pass above a later blocked", `${pass}\n${blocked}\n`, also(blocked)],
      ["a fail in a comment below a pass", `${pass}\n<!--\n${fail}\n-->\n`, also(fail)],
      ["a blocked in a fence below a pass", `${pass}\n\`\`\`\n${blocked}\n\`\`\`\n`, also(blocked)],
      ["a fail in an indented block below a pass", `${pass}\n\n    ${fail}\n`, also(fail)],
      [
        "a later fail in capitals and marks",
        `${pass}\n> **${kind.toUpperCase()} : _FAILED_**\n`,
        also(`> **${kind.toUpperCase()} : _FAILED_**`),
      ],
      ["a later fail with a bold label", `${pass}\n**${kind}**: fail\n`, also(`**${kind}**: fail`)],
      [
        "a fail behind a comment on its own line",
        `${pass}\n<!-- round 2 --> ${fail}\n`,
        also(fail),
      ],
      ["a pass in a fence only", `\`\`\`\n${pass}\n\`\`\`\n`, none],
      ["a pass in a comment only", `<!--\n${pass}\n-->\n`, none],
      ["a pass in a comment that is not closed", `<!--\n${pass}\n`, none],
      ["a pass in an indented block only", `Example:\n\n    ${pass}\n`, none],
    ])("refuses %s", async (_, text, reason) => {
      await expectNotReady(await written(text), [reason], args);
    });
  });

  it("refuses a later fail of another milestone's gate line", async () => {
    const s = await project(
      { "gate-M1-result-r1.md": "Gate M1: pass\nGate M2: fail\n" },
      { size: "large" },
    );
    await expectNotReady(s, ['gate-M1-result-r1.md also says "Gate M2: fail"'], M1);
  });

  it("is not moved by other lines that only begin with the word gate", async () => {
    const text = "## Gate criteria\nGate criteria: all\nGate M1: pass\nGate run: it did not fail\n";
    const s = await project({ "gate-M1-result-r1.md": text }, { size: "large" });
    await expectReady(s, M1);
  });
});

describe("publish --check: the whole-request reviews", () => {
  const said = (verdict: string) => `## Summary\n- Verdict: ${verdict}\n`;
  const APPROVE = said("**approve**. Nothing to fix.");
  const CHANGES = said("**request_changes**, for one fix.");
  const reviewed = (files: Record<string, string>, meta: Record<string, string> = {}) =>
    project(Object.fromEntries(Object.entries(files).map(([n, t]) => [`reviews/${n}`, t])), meta);
  const SEC = "reviews/request-security-r1.md";

  it.each<[string, Record<string, string>]>([
    ["the real form of an approval", { "request-security-r1.md": APPROVE }],
    ["a bare approval", { "request-security-r1.md": "Verdict: approve\n" }],
    ["a bold label", { "request-security-r1.md": "- **Verdict**: approve.\n" }],
    ["a kind with a hyphen", { "request-infra-deploy-r1.md": APPROVE }],
    [
      "an older request for changes below a newer approval",
      { "request-security-r1.md": CHANGES, "request-security-r2.md": APPROVE },
    ],
    [
      "r10 approving after r9 did not",
      { "request-security-r9.md": CHANGES, "request-security-r10.md": APPROVE },
    ],
    ["task reviews that ask for changes", { "T1-r1.md": CHANGES }],
    [
      "a template comment above the verdict",
      { "request-security-r1.md": `<!-- how -->\n${APPROVE}` },
    ],
  ])("accepts %s", async (_, files) => {
    await expectReady(await reviewed(files));
  });

  const says = (line: string) => `${SEC} says "${line}", not "Verdict: approve"`;
  const none = `${SEC} has no "Verdict: approve" line`;
  it.each<[string, string, string]>([
    ["request_changes", said("request_changes"), says("- Verdict: request_changes")],
    ["blocked", said("**blocked**."), says("- Verdict: **blocked**.")],
    ["no verdict line", "## Summary\nAll is well.\n", none],
    [
      "the template's own line",
      said("**approve | request_changes**."),
      says("- Verdict: **approve | request_changes**."),
    ],
    [
      "an approval with a condition",
      said("approve with changes"),
      says("- Verdict: approve with changes"),
    ],
    ["a word that only begins with approve", said("approved?"), says("- Verdict: approved?")],
    ["an approval that stands in a comment only", `<!--\n${APPROVE}-->\n`, none],
    ["an approval that stands in code only", `\`\`\`\n${APPROVE}\`\`\`\n`, none],
    [
      "a later request_changes",
      `${APPROVE}\nVerdict: request changes\n`,
      `${SEC} also says "Verdict: request changes"`,
    ],
    [
      "a later blocked in code",
      `${APPROVE}\`\`\`\n**Verdict**: blocked\n\`\`\`\n`,
      `${SEC} also says "**Verdict**: blocked"`,
    ],
    [
      "a later request_changes in a comment",
      `${APPROVE}<!-- Verdict: REQUEST_CHANGES -->\n`,
      `${SEC} also says "Verdict: REQUEST_CHANGES -->"`,
    ],
  ])("refuses %s", async (_, text, reason) => {
    await expectNotReady(await reviewed({ "request-security-r1.md": text }), [reason]);
  });

  it("asks the newest review of each kind", async () => {
    const s = await reviewed({ "request-infra-r1.md": CHANGES, "request-security-r2.md": APPROVE });
    await expectNotReady(s, [
      'reviews/request-infra-r1.md says "- Verdict: **request_changes**, for one fix.", not "Verdict: approve"',
    ]);
  });

  it.each([
    ["r10 after r9", "request-security-r9.md", "request-security-r10.md"],
    ["both files of one number", "request-security-r2.md", "request-security-r02.md"],
  ])("takes %s", async (_, fine, bad) => {
    const s = await reviewed({ [fine]: APPROVE, [bad]: said("blocked") });
    await expectNotReady(s, [`reviews/${bad} says "- Verdict: blocked", not "Verdict: approve"`]);
  });

  it.each(["request-security.md", "request-security-r1-again.md", "Request-infra-r1.MD"])(
    "refuses %s, a name of another form",
    async (name) => {
      const s = await reviewed({ [name]: APPROVE });
      await expectNotReady(s, [`reviews/${name} is not named request-<kind>-r<k>.md`]);
    },
  );

  it("refuses a review that cannot be read", async () => {
    const s = await project();
    mkdirSync(join(s.request(DEMO), SEC), { recursive: true });
    await expectNotReady(s, [`${SEC} cannot be read`]);
  });

  it("refuses a review that is a link to a file that is not there", async () => {
    const s = await project({ "reviews/T1-r1.md": APPROVE });
    symlinkSync(join(s.home, "gone"), join(s.request(DEMO), SEC));
    await expectNotReady(s, [`${SEC} cannot be read`]);
  });

  it("refuses when reviews/ cannot be read", async () => {
    const s = await project({ reviews: "not a folder" });
    await expectNotReady(s, ["reviews/ cannot be read"]);
  });

  it("asks a large request too", async () => {
    const s = await project(
      { "gate-M1-result-r1.md": "Gate M1: pass\n", [SEC]: said("blocked") },
      { size: "large" },
    );
    await expectNotReady(s, [says("- Verdict: blocked")], [...CHECK, "--milestone", "M1"]);
  });
});

describe("publish: the text that GitHub gets", () => {
  const bodyFile = (s: Sandbox) => {
    const call = s.requestCalls().find((c) => c[0] === "pr") ?? [];
    return call[call.indexOf("--body-file") + 1] as string;
  };

  it.each([
    ["a step that worked", { out: `RESULT ${DEMO} PR_OPEN ${PR_URL}\n` }, 0],
    ["a step that failed", { out: `RESULT ${DEMO} CHECK_FAILED /x\n`, code: 1 }, 1],
  ])("removes its copy of pr.md and the folder after %s", async (_, answer, code) => {
    const s = await project();
    s.answers("pr", answer);
    expect((await s.run(PUBLISH)).code).toBe(code);
    const file = bodyFile(s);
    expect(file.startsWith(join(tmpdir(), "devflow-pr-"))).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(dirname(file))).toBe(false);
  });

  it("hands over a copy that only this user can read, in a folder of its own", async () => {
    const s = await project();
    const seen = join(s.home, "seen");
    put(s.cwd, {
      "scripts/team/request.sh": [
        `if [ "$1" = pr ]; then`,
        `  { ls -ld "$(dirname "$6")"; ls -l "$6"; cat "$6"; } > '${seen}'`,
        `  echo "RESULT $2 PR_OPEN ${PR_URL}"`,
        "fi",
        "",
      ].join("\n"),
    });
    await s.git("commit", "-q", "-a", "-m", "chore: a request.sh that looks");
    await verifyHead(s);
    const run = await s.run(PUBLISH);
    expect(run.out, run.err).toBe(`${PR_OK}\n`);
    const [folder, file, ...text] = readFileSync(seen, "utf8").split("\n");
    expect(folder).toMatch(/^drwx------/);
    expect(file).toMatch(/^-rw-------/);
    expect(text.join("\n")).toBe(PR());
  });

  it("writes no file with --check", async () => {
    const s = await project();
    // Nothing can be made under a temporary folder that is not there.
    vi.stubEnv("TMPDIR", join(s.home, "nowhere"));
    try {
      await expectReady(s);
      // Control: without --check a file is needed.
      expect((await s.run(PUBLISH)).code).not.toBe(0);
      expect(s.requestCalls().filter((c) => c[0] === "pr")).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is the text that was checked, on create and on edit, when pr.md changes meanwhile", async () => {
    const s = await sandbox();
    await readyRequest(s, { issue: "" });
    await s.git("switch", "-q", `build/${DEMO}`);
    const pr = join(s.request(DEMO), "pr.md");
    const bin = join(s.home, "second-gh");
    const sent = join(s.home, "sent");
    // Copies the body file, then does what the stub gh of the project does.
    put(bin, {
      gh: [
        "#!/usr/bin/env bash",
        'all=("$@")',
        "while [ $# -gt 0 ]; do",
        `  if [ "$1" = --body-file ]; then cp "$2" '${sent}'; fi`,
        "  shift",
        "done",
        `PATH='${s.env.PATH}' exec gh "\${all[@]}"`,
        "",
      ].join("\n"),
    });
    chmodSync(join(bin, "gh"), 0o755);
    const env = {
      PATH: `${bin}:${s.env.PATH}`,
      TEAM_ALWAYS_CHECK: "1",
      TEAM_CHECK_CMD: `echo added-meanwhile >> '${pr}'`,
    };
    for (const step of ["pr create", "pr edit"]) {
      const checked = `## Summary\nAdds a, by ${step}.\n\nRequest: ${DEMO}\n`;
      writeFileSync(pr, checked);
      rmSync(sent, { force: true });
      const run = await s.run(PUBLISH, { env });
      expect(run.out, run.err).toBe(`${PR_OK}\n`);
      expect(s.ghCalls()).toContain(step);
      // Control: the check did change pr.md while it ran.
      expect(readFileSync(pr, "utf8")).toBe(`${checked}added-meanwhile\n`);
      expect(readFileSync(sent, "utf8")).toBe(checked);
      s.prView("OPEN");
    }
  });
});

describe("publish --check: no network", () => {
  it("runs no request.sh, no gh and nothing of Linear, with an origin that is not there", async () => {
    const s = await project({ issue: "ACME-14\n" }, {}, { linear: true });
    await s.git("remote", "set-url", "origin", join(s.cwd, "nowhere.git"));
    await expectReady(s);
    expect(s.requestCalls()).toEqual([]);
    expect(s.ghCalls()).toBe("");
    expect(s.fake?.requests).toEqual([]);
  });

  it("only notes what waits for the person", async () => {
    const s = await project({ "needs-user.md": "- [ ] one\n- [x] done\n- [ ] two\n" });
    const run = await s.run(CHECK);
    expect(run).toEqual({ code: 0, out: READY, err: "note: 2 things wait in needs-user.md\n" });
  });

  it("only notes a needs-user.md that cannot be read", async () => {
    const s = await project();
    mkdirSync(join(s.request(DEMO), "needs-user.md"));
    const run = await s.run(CHECK);
    expect(run).toEqual({ code: 0, out: READY, err: "note: needs-user.md cannot be read\n" });
  });
});

describe("publish: what it asks of request.sh", () => {
  it("runs overlap, then pr with the title and a file for the text", async () => {
    const s = await project();
    const run = await s.run(PUBLISH);
    expect(run).toEqual({ code: 0, out: `${PR_OK}\n`, err: "" });
    const file = expect.stringMatching(/\/pr\.md$/);
    const tip = await s.git("rev-parse", "HEAD");
    expect(s.requestCalls()).toEqual([
      ["overlap", DEMO],
      ["pr", DEMO, "--title", TITLE_TEXT, "--body-file", file, "--commit", tip],
    ]);
  });

  it("prints the SHARED lines of overlap as notes, with the branch", async () => {
    const s = await project();
    s.answers("overlap", {
      out: "BRANCH build/x files=2 last=a, now\n  AREA apps/web 2\n  SHARED apps/web/a.ts\nCLAIM db-schema x\nRESULT overlap OK branches=1 shared=1\n",
    });
    const run = await s.run(PUBLISH);
    expect(run.out).toBe(`${PR_OK}\n`);
    expect(run.err).toBe("note: SHARED apps/web/a.ts (build/x)\n");
  });

  it("prints at most 20 SHARED lines, then how many more", async () => {
    const s = await project();
    const shared = Array.from({ length: 23 }, (_, i) => `  SHARED f${i}\n`).join("");
    s.answers("overlap", { out: `BRANCH build/x\n${shared}RESULT overlap OK\n` });
    const run = await s.run(PUBLISH);
    expect(lines(run.err)).toHaveLength(21);
    expect(lines(run.err).at(-1)).toBe("note: ... and 3 more SHARED");
  });

  it("only notes an overlap that failed", async () => {
    const s = await project();
    s.answers("overlap", { out: "RESULT overlap FETCH_FAILED\n", code: 1 });
    const run = await s.run(PUBLISH);
    expect(run).toEqual({
      code: 0,
      out: `${PR_OK}\n`,
      err: "note: overlap not checked (FETCH_FAILED)\n",
    });
  });

  const failures: [string, { out?: string; err?: string; code?: number }, string][] = [
    [
      "a failed check",
      { out: `RESULT ${DEMO} CHECK_FAILED /x/pr.log\n`, code: 1 },
      "FAILED CHECK_FAILED /x/pr.log",
    ],
    ["a failed push", { out: `RESULT ${DEMO} PUSH_FAILED\n`, code: 1 }, "FAILED PUSH_FAILED"],
    ["a refusal", { out: `RESULT ${DEMO} REFUSED dirty\n`, code: 1 }, "REFUSED dirty"],
    ["no result and an error", { code: 1 }, "FAILED request.sh failed without a result"],
    [
      "no remote",
      { out: `RESULT ${DEMO} NO_REMOTE\n`, code: 1 },
      `FAILED there is no remote, so there is no pull request; the branch build/${DEMO} is only on this computer`,
    ],
    [
      "a dry run",
      { out: `RESULT ${DEMO} DRY_RUN\n` },
      "FAILED request.sh pr did not say that a pull request is open (DRY_RUN)",
    ],
    [
      "another word with text and exit 0",
      { out: `RESULT ${DEMO} DRY_RUN something\n` },
      "FAILED request.sh pr did not say that a pull request is open (DRY_RUN something)",
    ],
    [
      "silence with exit 0",
      {},
      "FAILED request.sh pr did not say that a pull request is open (no result)",
    ],
    [
      "PR_OPEN without an address",
      { out: `RESULT ${DEMO} PR_OPEN\n` },
      "FAILED request.sh pr did not say that a pull request is open (PR_OPEN)",
    ],
    [
      "PR_OPEN with exit 1",
      { out: `RESULT ${DEMO} PR_OPEN ${PR_URL}\n`, code: 1 },
      `FAILED PR_OPEN ${PR_URL}`,
    ],
  ];
  it.each(failures)("asks nothing of Linear after %s", async (_, answer, line) => {
    const s = await project({ issue: "ACME-14\n" }, {}, { linear: true });
    s.answers("pr", answer);
    const run = await s.run(PUBLISH);
    expect(run.code).toBe(1);
    expect(run.out).toBe(`${line}\n`);
    expect(s.fake?.requests).toEqual([]);
  });

  it("names every file of a conflict", async () => {
    const s = await project();
    const files = Array.from({ length: 9 }, (_, i) => `CONFLICT_FILE src/f${i}.ts`);
    s.answers("pr", { out: `${files.join("\n")}\nRESULT ${DEMO} CONFLICT\n`, code: 1 });
    const run = await s.run(PUBLISH);
    expect(run.out).toBe("FAILED CONFLICT\n");
    expect(lines(run.err)).toEqual(files);
  });
});

describe("publish: the Linear issue", () => {
  const issue14 = (s: Sandbox) => {
    const found = s.world.issues.find((i) => i.number === 14);
    if (!found) throw new Error("no issue 14");
    return found;
  };
  const stateOf = (s: Sandbox) => s.world.states.find((x) => x.id === issue14(s).stateId)?.name;
  async function withIssue(state = "In Progress") {
    const s = await project({ issue: "ACME-14\n" }, {}, { linear: true });
    const found = s.world.states.find((x) => x.name === state);
    if (!found) throw new Error(`no state ${state}`);
    Object.assign(issue14(s), { stateId: found.id, assigneeId: s.world.viewerId });
    return s;
  }

  it("moves it from In Progress to In Review and posts no comment", async () => {
    const s = await withIssue();
    const comments = s.world.comments.length;
    const run = await s.run(PUBLISH);
    expect(run).toEqual({ code: 0, out: `${PR_OK}; ACME-14 is In Review\n`, err: "" });
    expect(stateOf(s)).toBe("In Review");
    expect(s.world.comments).toHaveLength(comments);
    expect(run.out + run.err).not.toContain(KEY);
  });

  it("says the same when it is In Review already", async () => {
    const s = await withIssue("In Review");
    const run = await s.run(PUBLISH);
    expect(run.out).toBe(`${PR_OK}; ACME-14 is In Review\n`);
  });

  it("leaves any other status alone, with a note", async () => {
    const s = await withIssue("Done");
    const run = await s.run(PUBLISH);
    expect(run).toEqual({
      code: 0,
      out: `${PR_OK}\n`,
      err: "note: REFUSED ACME-14 is Done, not In Progress; nothing was changed\n",
    });
    expect(stateOf(s)).toBe("Done");
  });

  it("says that the pull request is open when Linear fails, and works when run again", async () => {
    const s = await withIssue();
    s.fake?.fail({ operation: "WriteIssueUpdate", kind: "http_500" });
    const first = await s.run(PUBLISH);
    expect(first.code).toBe(1);
    expect(first.out).toMatch(
      new RegExp(
        `^FAILED the pull request is open \\(${PR_URL}\\), but ACME-14 was not moved: .+; run the same command again\n$`,
      ),
    );
    expect(stateOf(s)).toBe("In Progress");
    const again = await s.run(PUBLISH);
    expect(again.out).toBe(`${PR_OK}; ACME-14 is In Review\n`);
    expect(stateOf(s)).toBe("In Review");
  });

  it("keeps the advice at the end of the answer when the reason is long", async () => {
    const s = await withIssue();
    const url = "https://github.com/example-organisation/a-market/pull/7";
    s.answers("pr", { out: `RESULT ${DEMO} PR_OPEN ${url}\n` });
    s.fake?.fail({ operation: "WriteIssueUpdate", kind: "http_500" });
    const run = await s.run(PUBLISH);
    expect(run.code).toBe(1);
    expect(run.out.length).toBeLessThanOrEqual(201);
    expect(run.out).toMatch(/but ACME-14 was not moved: .*…; run the same command again\n$/);
    // The whole reason is on stderr.
    expect(run.err).toMatch(/^note: FAILED .{40,}$/m);
  });

  it.each([
    ["there is no key", { DEVFLOW_LINEAR_KEY: "" }, "acme", "no Linear key"],
    ["the key opens another workspace", {}, "other", "the key opens the workspace"],
  ])(
    "answers FAILED when %s, says the pull request is open, and works after the fix",
    async (_, env, urlKey, reason) => {
      const s = await withIssue();
      s.world.workspace.urlKey = urlKey;
      const run = await s.run(PUBLISH, { env });
      expect(run.code).toBe(1);
      expect(run.out).toMatch(
        new RegExp(
          `^FAILED the pull request is open \\(${PR_URL}\\), but ACME-14 was not moved: .+; run the same command again\n$`,
        ),
      );
      expect(run.err).toContain(`note: FAILED ${reason}`);
      expect(stateOf(s)).toBe("In Progress");

      s.world.workspace.urlKey = "acme";
      const again = await s.run(PUBLISH);
      expect(again.out, again.err).toBe(`${PR_OK}; ACME-14 is In Review\n`);
      expect(stateOf(s)).toBe("In Review");
    },
  );

  it("moves nothing for a request without an issue", async () => {
    const s = await project({}, {}, { linear: true });
    const run = await s.run(PUBLISH);
    expect(run.out).toBe(`${PR_OK}\n`);
    expect(s.fake?.requests).toEqual([]);
  });

  it("only notes an issue in a project without settings", async () => {
    const s = await project({ issue: "ACME-14\n" });
    const run = await s.run(PUBLISH);
    expect(run).toEqual({
      code: 0,
      out: `${PR_OK}\n`,
      err: "note: no devflow.config.json here, so ACME-14 was not moved\n",
    });
  });
});

describe("publish from start to end, with the real request.sh", () => {
  async function ready(o: { linear?: boolean; origin?: boolean } = {}) {
    const s = await sandbox(o);
    await readyRequest(s, o.linear ? {} : { issue: "" });
    await s.git("switch", "-q", `build/${DEMO}`);
    const count = join(s.home, "checks");
    const env = { TEAM_CHECK_CMD: `echo run >> '${count}'` };
    const checks = () => (existsSync(count) ? lines(readFileSync(count, "utf8")).length : 0);
    return { s, env, checks };
  }
  const calls = (s: Sandbox) => lines(s.ghCalls()).map((c) => c.split(" ").slice(0, 2).join(" "));

  it("opens the pull request, then updates it without checking the same tree again", async () => {
    const { s, env, checks } = await ready();
    const first = await s.run(PUBLISH, { env });
    expect(first.out, first.err).toBe(`${PR_OK}\n`);
    expect(first.code).toBe(0);
    expect(await s.git("ls-remote", "origin", `refs/heads/build/${DEMO}`)).toContain(
      await s.git("rev-parse", "HEAD"),
    );
    expect(checks()).toBe(1);
    s.prView("OPEN");
    const again = await s.run(PUBLISH, { env });
    expect(again.out, again.err).toBe(`${PR_OK}\n`);
    expect(checks()).toBe(1);
    expect(calls(s)).toEqual(["pr view", "pr create", "pr view", "pr edit"]);
  });

  it("moves the issue too, with the fake Linear, and can never merge", async () => {
    const { s, env } = await ready({ linear: true });
    const found = s.world.issues.find((i) => i.number === 14);
    const inProgress = s.world.states.find((x) => x.name === "In Progress");
    if (!found || !inProgress) throw new Error("the fake world changed");
    Object.assign(found, { stateId: inProgress.id, assigneeId: s.world.viewerId });
    const main = await s.git("ls-remote", "origin", "refs/heads/main");
    const run = await s.run(PUBLISH, { env });
    expect(run.out, run.err).toBe(`${PR_OK}; ACME-14 is In Review\n`);
    s.prView("OPEN");
    await s.run(PUBLISH, { env });
    const allowed = ["pr view", "pr create", "pr edit", "auth status"];
    expect(calls(s).filter((c) => !allowed.includes(c))).toEqual([]);
    expect(calls(s)).toContain("pr create");
    expect(await s.git("ls-remote", "origin", "refs/heads/main")).toBe(main);
  });

  it("fails without a remote and says where the branch is", async () => {
    const { s, env } = await ready({ origin: false });
    const run = await s.run(PUBLISH, { env });
    expect(run.code).toBe(1);
    expect(run.out).toBe(
      `FAILED there is no remote, so there is no pull request; the branch build/${DEMO} is only on this computer\n`,
    );
    expect(run.err).toContain("note: overlap not checked (NO_REMOTE)\n");
    expect(s.ghCalls()).toBe("");
  });

  it("names the file when main has moved against the branch", async () => {
    const { s, env } = await ready();
    await s.git("switch", "-q", "main");
    put(s.cwd, { "a.txt": "theirs\n" });
    await s.git("add", "a.txt");
    await s.git("commit", "-q", "-m", "feat: theirs");
    await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
    const run = await s.run(PUBLISH, { env });
    expect(run.out).toBe("FAILED CONFLICT\n");
    expect(run.err).toContain("CONFLICT_FILE a.txt\n");
    expect(s.ghCalls()).toBe("");
  });

  it("is refused by nothing but the file that is taken away", async () => {
    const { s } = await ready();
    rmSync(join(s.request(DEMO), "verify.md"));
    const run = await s.run(CHECK);
    expect(run.out).toBe(`REFUSED ${DEMO} is not ready: verify.md is missing\n`);
  });
});

/** The reason for a merge after the checked commit that is not excused. */
const MORE = (merged: string, was: string, name = "verify.md") =>
  `merge ${merged.slice(0, 12)} after ${name} checked ${was.slice(0, 12)} holds more than a clean merge of main: run Verify again`;

describe("publish --check: the commit that was checked", () => {
  const UNKNOWN = "0123456789abcdef0123456789abcdef01234567";
  const short = (sha: string) => sha.slice(0, 12);
  const NOTE = "note: main was merged in after Verify and only the check ran on it\n";
  const NO_LINE = 'verify.md has no "Commit: <40 hex digits>" line';
  const head = (s: Sandbox) => s.git("rev-parse", "HEAD");
  const verified = (s: Sandbox, lines: string) =>
    put(s.request(DEMO), { "verify.md": `## Summary\nVerify: pass\n${lines}` });
  const commit = async (s: Sandbox, subject: string) => {
    await s.git("commit", "-q", "--allow-empty", "-m", subject);
    return head(s);
  };
  /** A new commit on main, on origin too unless `local`; leaves the request branch checked out. */
  async function mainMoves(s: Sandbox, o: { local?: boolean } = {}) {
    await s.git("switch", "-q", "main");
    const sha = await commit(s, "feat: theirs");
    if (!o.local) await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
    return sha;
  }
  const merge = async (s: Sandbox, ...what: string[]) => {
    await s.git("merge", "-q", "--no-ff", "--no-edit", ...what);
    return head(s);
  };
  const readyWithNote = async (s: Sandbox) =>
    expect(await s.run(CHECK)).toEqual({ code: 0, out: READY, err: NOTE });

  it("is ready without a note when the commit is HEAD (control)", async () => {
    const s = await project();
    verified(s, COMMIT(await head(s)));
    await expectReady(s);
  });

  it.each([
    ["no line", () => ""],
    ["a line in a comment only", (sha: string) => `<!--\n${COMMIT(sha)}-->\n`],
    ["a line in a fence only", (sha: string) => `\`\`\`\n${COMMIT(sha)}\`\`\`\n`],
    ["a line in an indented block only", (sha: string) => `\n    ${COMMIT(sha)}`],
  ])("refuses a verify.md with %s", async (_, text) => {
    const s = await project();
    verified(s, text(await head(s)));
    await expectNotReady(s, [NO_LINE]);
  });

  it.each([
    ["39 digits", "Commit: 0123456789abcdef0123456789abcdef0123456"],
    ["41 digits", "Commit: 0123456789abcdef0123456789abcdef012345678"],
    ["a letter that is no digit", "Commit: g123456789abcdef0123456789abcdef01234567"],
    ["a short id", "Commit: 0123456"],
    ["words after it", `Commit: ${UNKNOWN} and more`],
    ["marks around it", `Commit: \`${UNKNOWN}\``],
  ])("refuses a line with %s", async (_, line) => {
    const s = await project();
    verified(s, `${line}\n`);
    const [reason] = (await s.run(CHECK)).err.split("\n");
    expect(reason).toMatch(/^verify\.md says "Commit: .*, not "Commit: <40 hex digits>"$/);
  });

  it("takes the first line: a good one below a bad one does not help", async () => {
    const s = await project();
    verified(s, `Commit: later\n${COMMIT(await head(s))}`);
    await expectNotReady(s, ['verify.md says "Commit: later", not "Commit: <40 hex digits>"']);
  });

  it("takes the first line: a bad one below a good one does not count", async () => {
    const s = await project();
    verified(s, `${COMMIT(await head(s))}${COMMIT(UNKNOWN)}`);
    await expectReady(s);
  });

  it("refuses a commit that git does not know", async () => {
    const s = await project();
    verified(s, COMMIT(UNKNOWN));
    await expectNotReady(s, [`verify.md checked ${short(UNKNOWN)}, which git does not know`]);
  });

  it("refuses a commit made after Verify", async () => {
    const s = await project();
    const was = await head(s);
    const after = await commit(s, "fix: after Verify");
    await expectNotReady(s, [
      `commit ${short(after)} was made after verify.md checked ${short(was)}`,
    ]);
  });

  it("refuses when HEAD was moved back behind the checked commit", async () => {
    const s = await project();
    const was = await head(s);
    await s.git("reset", "-q", "--hard", "HEAD~1");
    await expectNotReady(s, [`verify.md checked ${short(was)}, which is not in HEAD`]);
  });

  it("refuses a commit of a branch that is not in HEAD", async () => {
    const s = await project();
    await s.git("switch", "-q", "-c", "aside");
    const aside = await commit(s, "feat: aside");
    await s.git("switch", "-q", `build/${DEMO}`);
    verified(s, COMMIT(aside));
    await expectNotReady(s, [`verify.md checked ${short(aside)}, which is not in HEAD`]);
  });

  it("says not in HEAD when both sides went on after their common commit", async () => {
    const s = await project();
    await s.git("switch", "-q", "-c", "aside");
    const aside = await commit(s, "feat: aside");
    await s.git("switch", "-q", `build/${DEMO}`);
    await commit(s, "fix: here");
    verified(s, COMMIT(aside));
    await expectNotReady(s, [`verify.md checked ${short(aside)}, which is not in HEAD`]);
  });

  it("is ready with one note after one or two merges of origin/main", async () => {
    const s = await project();
    await mainMoves(s);
    await merge(s, "origin/main");
    await readyWithNote(s);
    await mainMoves(s);
    await merge(s, "origin/main");
    await readyWithNote(s);
  });

  it("refuses a commit made after a merge of main", async () => {
    const s = await project();
    const was = await head(s);
    await mainMoves(s);
    await merge(s, "origin/main");
    const after = await commit(s, "fix: after the merge");
    await expectNotReady(s, [
      `commit ${short(after)} was made after verify.md checked ${short(was)}`,
    ]);
  });

  const BRINGS = (merged: string, was: string) => MORE(merged, was);

  it("refuses a merge of a branch that is not main", async () => {
    const s = await project();
    const was = await head(s);
    await s.git("switch", "-q", "-c", "aside", "main");
    await commit(s, "feat: aside");
    await s.git("switch", "-q", `build/${DEMO}`);
    const merged = await merge(s, "aside");
    await expectNotReady(s, [BRINGS(merged, was)]);
  });

  it("refuses a merge of main and another branch at once", async () => {
    const s = await project();
    const was = await head(s);
    await s.git("switch", "-q", "-c", "aside", "main");
    await commit(s, "feat: aside");
    await s.git("switch", "-q", `build/${DEMO}`);
    await mainMoves(s);
    const merged = await merge(s, "origin/main", "aside");
    await expectNotReady(s, [BRINGS(merged, was)]);
  });

  it("refuses a merge of a main commit that origin does not have", async () => {
    const s = await project();
    const was = await head(s);
    await mainMoves(s, { local: true });
    const merged = await merge(s, "main");
    await expectNotReady(s, [BRINGS(merged, was)]);
  });

  it("goes by main when there is no origin", async () => {
    const s = await project({}, {}, { origin: false });
    await mainMoves(s, { local: true });
    await merge(s, "main");
    await readyWithNote(s);
  });

  it("asks the gate of a large request for the line too", async () => {
    const s = await project({ "gate-M1-result-r1.md": "Gate M1: pass\n" }, { size: "large" });
    const args = [...CHECK, "--milestone", "M1"];
    await expectReady(s, args);
    put(s.request(DEMO), { "gate-M1-result-r1.md": "Gate M1: pass\n" });
    await expectNotReady(s, ['gate-M1-result-r1.md has no "Commit: <40 hex digits>" line'], args);
  });
});

describe("publish --check: tasks that board.md calls merged", () => {
  const two = { "board.md": BOARD(ROW("T1", "merged"), ROW("T2", "merged")) };
  const MISSING = `task T2 is merged in board.md, but no commit on build/${DEMO} ends in [T2]`;
  /** A project with one more commit, and a Verify of it. */
  async function withCommit(subject: string, body = "", o: { origin?: boolean } = {}) {
    const s = await project(two, {}, o);
    await s.git("commit", "-q", "--allow-empty", "-m", subject, ...(body ? ["-m", body] : []));
    await verifyHead(s);
    return s;
  }

  it("is ready when each has a commit whose subject ends in its id (control)", async () => {
    await expectReady(await withCommit("feat: b [T2]"));
  });

  it.each([
    ["no commit names it", "feat: b", ""],
    ["the id is not at the end", "feat: [T2] b", ""],
    ["only the body names it", "feat: b", "for [T2]"],
    ["only a longer id is there", "feat: b [T22]", ""],
  ])("refuses a task when %s", async (_, subject, body) => {
    await expectNotReady(await withCommit(subject, body), [MISSING]);
  });

  it.each([true, false])("does not take a commit that main has (origin: %s)", async (origin) => {
    const s = await project(two, {}, { origin });
    await s.git("switch", "-q", "main");
    await s.git("commit", "-q", "--allow-empty", "-m", "feat: of another request [T2]");
    if (origin) await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
    await s.git("merge", "-q", "--no-ff", "--no-edit", "main");
    await verifyHead(s);
    await expectNotReady(s, [MISSING]);
  });

  it("is ready without an origin, going by main", async () => {
    await expectReady(await withCommit("feat: b [T2]", "", { origin: false }));
  });

  it("finds a task id that board.md writes with marks", async () => {
    await expectReady(await project({ "board.md": BOARD(ROW("**T1**", "merged")) }));
  });

  it("does not count a request as ready when the branch cannot be listed", async () => {
    const s = await project();
    await s.git("update-ref", "-d", "refs/remotes/origin/main");
    await expectNotReady(s, [`git cannot list the commits of build/${DEMO} beyond origin/main`]);
  });

  it.each<[string, Files, Record<string, string>, string[]]>([
    ["small", {}, {}, CHECK],
    [
      "large",
      { "gate-M1-result-r1.md": "Gate M1: pass\n" },
      { size: "large" },
      [...CHECK, "--milestone", "M1"],
    ],
  ])("refuses a %s request without a log", async (_, files, meta, args) => {
    await expectNotReady(await project({ ...files, log: null }, meta), ["log is missing"], args);
  });
});

describe("publish --check: the reviews a kind needs, and their age", () => {
  const APPROVE = "## Summary\n- Verdict: approve\n";
  const MERGE = (time: string) => `${time} integrate T1 merged abc123\n`;
  const NEXT = (time: string) => `${time} next: build/x restarted from origin/main; old tip abc\n`;
  const SEC = "reviews/request-security-r<k>.md is missing";
  const INFRA = "reviews/request-infra-r<k>.md is missing";

  it.each([
    ["security", {}, SEC],
    ["security", { "reviews/request-infra-r1.md": APPROVE }, SEC],
    ["security", { "reviews/T1-r1.md": APPROVE }, SEC],
    ["infra-deploy", {}, INFRA],
    ["infra-deploy", { "reviews/request-security-r1.md": APPROVE }, INFRA],
  ])("refuses the kind %s with %j", async (kind, files, reason) => {
    await expectNotReady(await project(files, { kind }), [reason]);
  });

  it.each([
    ["security", "request-security-r1.md"],
    ["infra-deploy", "request-infra-r1.md"],
    ["infra-deploy", "request-infra-deploy-r1.md"],
  ])("accepts the kind %s with %s", async (kind, name) => {
    await expectReady(await project({ [`reviews/${name}`]: APPROVE }, { kind }));
  });

  it("says once that the log does not say when, with a result and a review", async () => {
    const s = await project({
      "reviews/request-security-r1.md": APPROVE,
      log: MERGE("yesterday"),
    });
    await expectNotReady(s, ["log does not say when T1 was merged"]);
  });

  it("asks a large security request for a review too", async () => {
    const s = await project(
      { "gate-M1-result-r1.md": "Gate M1: pass\n" },
      { size: "large", kind: "security" },
    );
    await expectNotReady(s, [SEC], [...CHECK, "--milestone", "M1"]);
  });

  async function dated(files: Record<string, string>, log: string, kind = "feat") {
    const s = await project(
      { ...Object.fromEntries(Object.keys(files).map((n) => [`reviews/${n}`, APPROVE])), log },
      { kind },
    );
    for (const [name, time] of Object.entries(files)) {
      utimesSync(join(s.request(DEMO), "reviews", name), new Date(time), new Date(time));
    }
    utimesSync(join(s.request(DEMO), "verify.md"), new Date("2027-01-01"), new Date("2027-01-01"));
    return s;
  }
  const OLD = (name: string) => `reviews/${name} is older than the last merged task, T1`;

  it.each(["security", "feat"])("refuses an approval of a %s request from before it", async (k) => {
    const s = await dated(
      { "request-security-r1.md": "2026-01-05T11:59:59Z" },
      MERGE("2026-01-05T12:00:00Z"),
      k,
    );
    await expectNotReady(s, [OLD("request-security-r1.md")]);
  });

  it("accepts one written after the merge, whatever older rounds there are", async () => {
    await expectReady(
      await dated(
        {
          "request-security-r1.md": "2026-01-05T09:00:00Z",
          "request-security-r2.md": "2026-01-05T12:00:00Z",
        },
        MERGE("2026-01-05T12:00:00Z"),
        "security",
      ),
    );
  });

  it("asks the newest of each sort to be new", async () => {
    const s = await dated(
      {
        "request-infra-r1.md": "2026-01-05T09:00:00Z",
        "request-security-r1.md": "2026-01-05T13:00:00Z",
      },
      MERGE("2026-01-05T12:00:00Z"),
    );
    await expectNotReady(s, [OLD("request-infra-r1.md")]);
  });

  it("refuses an approval from before the milestone began", async () => {
    const s = await dated(
      { "request-security-r1.md": "2026-01-05T11:00:00Z" },
      NEXT("2026-01-05T12:00:00Z"),
    );
    await expectNotReady(s, [
      "reviews/request-security-r1.md is older than the start of this milestone",
    ]);
  });
});

describe("publish --check: a fail in an odd form", () => {
  const M1 = [...CHECK, "--milestone", "M1"];
  const FORMS: [string, (line: string) => string][] = [
    ["a numbered line", (line) => `1. ${line}`],
    ["a number with a bracket", (line) => `2) ${line}`],
    ["a numbered line in bold", (line) => `10. **${line}**`],
    ["a number in a list", (line) => `- 3. ${line}`],
    ["a table cell", (line) => `| M1 | ${line} | log |`],
    ["a table cell in bold, without outer pipes", (line) => `M1 | **${line}**`],
  ];
  const OF = [
    ["verify.md", "Verify: pass", "Verify: fail", {}, CHECK],
    ["verify.md", "Verify: pass", "Verify: blocked", {}, CHECK],
    ["gate-M1-result-r1.md", "Gate M1: pass", "Gate M1: fail", { size: "large" }, M1],
    ["walk.md", "Product walk: pass", "Product walk: fail", {}, CHECK],
    ["reviews/request-security-r1.md", "Verdict: approve", "Verdict: request_changes", {}, CHECK],
    ["reviews/request-security-r1.md", "Verdict: approve", "Verdict: blocked", {}, CHECK],
  ] as const;

  describe.each(OF)("%s with %s, then %s", (name, pass, fail, meta, args) => {
    it.each(FORMS)("refuses %s", async (_, form) => {
      const s = await project({ [name]: `${pass}\n${form(fail)}\n` }, meta);
      const run = await s.run([...args]);
      expect(run.code, run.out + run.err).toBe(1);
      expect(lines(run.err)).toEqual([expect.stringContaining(`${name} also says "`)]);
      expect(run.err).toContain(fail);
    });

    it("accepts the same forms of a pass (control)", async () => {
      const text = FORMS.map(([, form]) => form(pass)).join("\n");
      await expectReady(await project({ [name]: `${pass}\n${text}\n` }, meta), [...args]);
    });
  });

  it.each(["- ", "1. ", "* ", "2) "])("does not count a pass in a fence after %j", async (mark) => {
    const s = await project({ "verify.md": `${mark}\`\`\`\n   Verify: pass\n   \`\`\`\n` });
    await expectNotReady(s, ['verify.md has no "Verify: pass" line']);
  });

  it("counts a pass below a fence that opened on a list item and was closed", async () => {
    await expectReady(await project({ "verify.md": "- ```sh\n  ls\n  ```\n\nVerify: pass\n" }));
  });

  it.each([
    "Gate-M1-result-r2.md",
    "gate-m1-result-r2.md",
    "gate-M1-Result-r2.md",
    "gate-M1-result-r2.MD",
  ])("refuses %s beside a passed gate", async (name) => {
    const s = await project(
      { "gate-M1-result-r1.md": "Gate M1: pass\n", [name]: "Gate M1: fail\n" },
      { size: "large" },
    );
    await expectNotReady(s, [`${name} is not named gate-M1-result-r<k>.md`], M1);
  });

  it("does not take approve.word for an approval", async () => {
    const s = await project({ "reviews/request-security-r1.md": "Verdict: approve.word\n" });
    await expectNotReady(s, [
      'reviews/request-security-r1.md says "Verdict: approve.word", not "Verdict: approve"',
    ]);
  });
});

describe("publish: the private copy when the step throws", () => {
  it("is removed, with its folder", async () => {
    const s = await project();
    rmSync(join(s.cwd, "scripts/team/request.sh"));
    await s.git("commit", "-q", "-a", "-m", "chore: no request.sh");
    await verifyHead(s);
    const tmp = join(s.home, "tmp");
    mkdirSync(tmp);
    vi.stubEnv("TMPDIR", tmp);
    try {
      const run = await s.run(PUBLISH);
      expect(run.out).toBe("REFUSED this project has no scripts/team/request.sh\n");
      // Control: the copy is made under this folder.
      expect(tmpdir()).toBe(tmp);
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("publish: a newer main merged by request.sh", () => {
  const NOTE = "note: main was merged in after Verify and only the check ran on it\n";
  const moveMain = async (s: Sandbox) => {
    await s.git("switch", "-q", "main");
    put(s.cwd, { "b.txt": `${await s.git("rev-parse", "HEAD")}\n` });
    await s.git("add", "b.txt");
    await s.git("commit", "-q", "-m", "feat: theirs");
    await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
  };

  it.each(["publish", "sync"])("stays ready after %s merged it", async (who) => {
    const s = await sandbox();
    await readyRequest(s, { issue: "" });
    await s.git("switch", "-q", `build/${DEMO}`);
    const verified = await s.git("rev-parse", "HEAD");
    await moveMain(s);
    if (who === "publish") {
      const first = await s.run(PUBLISH);
      expect(first.out, first.err).toBe(`${PR_OK}\n`);
      s.prView("OPEN");
    } else {
      const synced = await s.team("sync", DEMO);
      expect(synced.out, synced.err).toContain(`RESULT ${DEMO} SYNCED`);
    }
    // Control: request.sh did make a merge commit.
    expect(await s.git("rev-parse", "HEAD^1")).toBe(verified);
    const again = await s.run(PUBLISH);
    expect(again.out, again.err).toBe(`${PR_OK}\n`);
    expect(again.err).toContain(NOTE);
  });

  it("refuses the gate of a milestone after request.sh next", async () => {
    const s = await sandbox();
    await s.team("new", "demo", "--size", "large");
    put(s.cwd, { "a.txt": "a\n" });
    await s.git("add", "a.txt");
    await s.git("commit", "-q", "-m", "feat(web): add a [T1]");
    const old = await s.git("rev-parse", "HEAD");
    put(s.request(DEMO), {
      "gate-M1-result-r1.md": `Gate M1: pass\n${COMMIT(old)}`,
      "pr.md": PR(),
    });
    const args = [...CHECK, "--milestone", "M1"];
    await expectReady(s, args);
    // The squash merge of the pull request, as GitHub makes it.
    await s.git("switch", "-q", "main");
    await s.git("merge", "-q", "--squash", `build/${DEMO}`);
    await s.git("commit", "-q", "-m", "feat: milestone one");
    await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
    s.prView("MERGED", old);
    const next = await s.team("next", DEMO);
    expect(next.out, next.err).toContain(`RESULT ${DEMO} NEXT_READY`);
    const run = await s.run(args);
    expect(run.code).toBe(1);
    expect(run.err).toContain(
      `gate-M1-result-r1.md checked ${old.slice(0, 12)}, which is not in HEAD\n`,
    );
  });
});

describe("publish: only a clean merge of main is excused", () => {
  const NOTE = "note: main was merged in after Verify and only the check ran on it";
  const LOCK_NOTE = `${NOTE}; pnpm-lock.yaml differs from a plain merge`;
  const head = (s: Sandbox) => s.git("rev-parse", "HEAD");
  const write = async (s: Sandbox, files: Record<string, string>, subject: string) => {
    put(s.cwd, files);
    await s.git("add", "-A");
    await s.git("commit", "-q", "-m", subject);
  };
  const onMain = async (s: Sandbox, files: Record<string, string>) => {
    await s.git("switch", "-q", "main");
    await write(s, files, "feat: theirs");
    await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
  };
  /** Merges origin/main; `files` are written into the merge commit before it is made. */
  const mergeWith = async (s: Sandbox, files: Record<string, string>, ...options: string[]) => {
    // A conflict ends the command with an error; the files below resolve it.
    await s.git("merge", "-q", "--no-ff", "--no-commit", ...options, "origin/main").catch(() => {});
    put(s.cwd, files);
    await s.git("add", "-A");
    await s.git("commit", "-q", "--no-edit");
    return head(s);
  };
  /** A project whose branch changed `ours` before the Verify. */
  async function verifiedProject(ours: Record<string, string> = { "a.txt": "ours\n" }) {
    const s = await project();
    await write(s, ours, "feat: ours");
    await verifyHead(s);
    return { s, was: await head(s) };
  }
  const refusedFor = async (s: Sandbox, was: string, merged?: string) =>
    expectNotReady(s, [MORE(merged ?? (await head(s)), was)]);
  const readyWith = async (s: Sandbox, note: string) =>
    expect(await s.run(CHECK)).toEqual({ code: 0, out: READY, err: `${note}\n` });

  it("accepts a merge that git makes itself, also with changes on both sides (control)", async () => {
    const { s } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    await mergeWith(s, {});
    await readyWith(s, NOTE);
  });

  it("refuses a merge of main with a new file in it", async () => {
    const { s, was } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    await mergeWith(s, { "extra.txt": "extra\n" });
    await refusedFor(s, was);
  });

  it("refuses a conflict that was resolved by hand", async () => {
    const { s, was } = await verifiedProject();
    await onMain(s, { "a.txt": "theirs\n" });
    await mergeWith(s, { "a.txt": "both\n" });
    await refusedFor(s, was);
  });

  it("refuses a resolved conflict although its tree is the one git would write", async () => {
    // A file that was on main from the start: ours changes it, main removes it. Git keeps ours in
    // the tree it writes, and calls that a conflict.
    const file = "scripts/team/request.sh";
    const { s, was } = await verifiedProject({ [file]: "exit 0\n" });
    await s.git("switch", "-q", "main");
    await s.git("rm", "-q", file);
    await s.git("commit", "-q", "-m", "feat: remove it");
    await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
    const merged = await mergeWith(s, {});
    // Control: the two trees are the same, so only the conflict can refuse it.
    const written = await exec("git", ["merge-tree", "--write-tree", was, "origin/main"], s.cwd, {
      ...s.env,
      HOME: s.home,
    });
    expect(written.code).toBe(1);
    expect(written.out.split("\n")[0]).toBe(await s.git("rev-parse", `${merged}^{tree}`));
    await refusedFor(s, was, merged);
  });

  it("refuses a merge made by hand with a new file, though main had not moved", async () => {
    const { s, was } = await verifiedProject();
    put(s.cwd, { "extra.txt": "extra\n" });
    await s.git("add", "-A");
    const tree = await s.git("write-tree");
    const merged = await s.git(
      "commit-tree",
      tree,
      "-p",
      was,
      "-p",
      "origin/main",
      "-m",
      "Merge main",
    );
    await s.git("reset", "-q", "--hard", merged);
    await refusedFor(s, was);
  });

  it("refuses a merge that throws away what main changed", async () => {
    const { s, was } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    await s.git("merge", "-q", "--no-ff", "--no-edit", "-s", "ours", "origin/main");
    await refusedFor(s, was);
  });

  it("refuses a merge with more than two parents, all of them on main", async () => {
    const { s, was } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    const tree = await s.git("merge-tree", "--write-tree", was, "origin/main");
    const merged = await s.git(
      "commit-tree",
      tree,
      "-p",
      was,
      "-p",
      "origin/main",
      "-p",
      "origin/main~1",
      "-m",
      "Merge main",
    );
    await s.git("reset", "-q", "--hard", merged);
    await refusedFor(s, was);
  });

  it("accepts a different pnpm-lock.yaml and names it in the note", async () => {
    const { s } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    await mergeWith(s, { "pnpm-lock.yaml": "rebuilt\n" });
    await readyWith(s, LOCK_NOTE);
  });

  it.each([
    ["another file with it", { "pnpm-lock.yaml": "rebuilt\n", "extra.txt": "x\n" }],
    ["a pnpm-lock.yaml in a folder", { "web/pnpm-lock.yaml": "rebuilt\n" }],
  ])("refuses %s", async (_, files) => {
    const { s, was } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    await mergeWith(s, files);
    await refusedFor(s, was);
  });

  /** A `git` in front of the real one that runs it and then says it failed. */
  async function failing(command: string, then: string) {
    const { s, was } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    const bin = join(s.home, "broken-git");
    const real = (await exec("which", ["git"], s.cwd, process.env)).out.trim();
    put(bin, {
      git: [
        "#!/usr/bin/env bash",
        `case " $* " in *" ${command} "*) ${then} ;; esac`,
        `exec '${real}' "$@"`,
        "",
      ].join("\n"),
    });
    chmodSync(join(bin, "git"), 0o755);
    return { s, was, real, env: { PATH: `${bin}:${s.env.PATH}` } };
  }

  it.each([
    ["merge-tree answers and exits 2", "merge-tree", `"REAL" "$@"; exit 2`, {}],
    ["git does not know merge-tree --write-tree", "merge-tree", "exit 129", {}],
    ["merge-tree says nothing", "merge-tree", "exit 0", {}],
    ["diff-tree fails", "diff-tree", "exit 1", { "extra.txt": "x\n" }],
    ["diff-tree names no file of trees that differ", "diff-tree", "exit 0", { "extra.txt": "x\n" }],
    ["merge-tree reports a conflict and names no file", "merge-tree", `"REAL" "$@"; exit 1`, {}],
  ])("refuses when %s", async (_, command, then, extra) => {
    const real = (await exec("which", ["git"], tmpdir(), process.env)).out.trim();
    const { s, was, env } = await failing(command, then.replace("REAL", real));
    const merged = await mergeWith(s, extra);
    const run = await s.run(CHECK, { env });
    expect(run.code, run.out + run.err).toBe(1);
    expect(lines(run.err)).toEqual([MORE(merged, was)]);
  });

  const SUBMODULE = '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n\tignore = all\n';
  const link = (s: Sandbox, commit: string) =>
    s.git("update-index", "--add", "--cacheinfo", `160000,${commit},lib`);

  /** Verified with a submodule on main whose changes .gitmodules says to ignore, and main moved. */
  async function withSubmodule() {
    const { s } = await verifiedProject();
    await s.git("switch", "-q", "main");
    put(s.cwd, { ".gitmodules": SUBMODULE });
    await s.git("add", ".gitmodules");
    await link(s, await head(s));
    await s.git("commit", "-q", "-m", "feat: a submodule");
    await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
    await s.git("merge", "-q", "--no-ff", "--no-edit", "origin/main");
    // An empty folder is a submodule that was never fetched.
    mkdirSync(join(s.cwd, "lib"), { recursive: true });
    await verifyHead(s);
    const was = await head(s);
    await onMain(s, { "b.txt": "theirs\n" });
    await s.git("merge", "-q", "--no-ff", "--no-commit", "origin/main");
    return { s, was };
  }

  it("accepts a clean merge in a project with such a submodule (control)", async () => {
    const { s } = await withSubmodule();
    await s.git("commit", "-q", "--no-edit");
    await readyWith(s, NOTE);
  });

  it.each([
    ["alone", {}],
    ["together with a changed lockfile", { "pnpm-lock.yaml": "rebuilt\n" }],
  ])("refuses an ignored submodule that the merge changes, %s", async (_, files) => {
    const { s, was } = await withSubmodule();
    put(s.cwd, files);
    await s.git("add", "-A");
    await link(s, was);
    await s.git("commit", "-q", "--no-edit");
    await refusedFor(s, was);
  });

  it("is not moved by a replace ref that shows a clean merge in place of the real one", async () => {
    const { s, was } = await verifiedProject();
    await onMain(s, { "b.txt": "theirs\n" });
    const clean = await s.git("merge-tree", "--write-tree", was, "origin/main");
    const merged = await mergeWith(s, { "extra.txt": "x\n" });
    const shown = await s.git(
      "commit-tree",
      clean,
      "-p",
      was,
      "-p",
      "origin/main",
      "-m",
      "Merge main",
    );
    await s.git("replace", merged, shown);
    // The files of the replacement, so that git with replace refs sees nothing uncommitted.
    await s.git("reset", "-q", "--hard", "HEAD");
    expect(await s.git("status", "--porcelain")).toBe("");
    const run = await s.run(CHECK);
    expect(run.code, run.out + run.err).toBe(1);
    expect(lines(run.err)).toContain(MORE(merged, was));
  });

  it("refuses the gate of a large request the same way", async () => {
    const s = await project({ "gate-M1-result-r1.md": "Gate M1: pass\n" }, { size: "large" });
    const was = await head(s);
    await onMain(s, { "b.txt": "theirs\n" });
    const merged = await mergeWith(s, { "extra.txt": "x\n" });
    await expectNotReady(
      s,
      [MORE(merged, was, "gate-M1-result-r1.md")],
      [...CHECK, "--milestone", "M1"],
    );
  });

  // A large request has no task check that would fail too.
  it("refuses a large request when git cannot say whether the merged commit is on main", async () => {
    const s = await project({ "gate-M1-result-r1.md": "Gate M1: pass\n" }, { size: "large" });
    const was = await head(s);
    await s.git("switch", "-q", "-c", "aside", "main");
    await write(s, { "b.txt": "aside\n" }, "feat: aside");
    await s.git("switch", "-q", `build/${DEMO}`);
    await s.git("merge", "-q", "--no-ff", "--no-edit", "aside");
    await s.git("update-ref", "-d", "refs/remotes/origin/main");
    await expectNotReady(
      s,
      [MORE(await head(s), was, "gate-M1-result-r1.md")],
      [...CHECK, "--milestone", "M1"],
    );
  });

  it("accepts a commit id written in capitals", async () => {
    const s = await project();
    put(s.request(DEMO), {
      "verify.md": `Verify: pass\nCommit: ${(await head(s)).toUpperCase()}\n`,
    });
    await expectReady(s);
  });

  describe("with the real request.sh", () => {
    async function ready() {
      const s = await sandbox();
      await readyRequest(s, { issue: "" });
      await s.git("switch", "-q", `build/${DEMO}`);
      return { s, was: await head(s) };
    }

    it("refuses a file added to the merge that sync made, and pushes nothing", async () => {
      const { s, was } = await ready();
      await onMain(s, { "b.txt": "theirs\n" });
      expect((await s.team("sync", DEMO)).code).toBe(0);
      put(s.cwd, { "extra.txt": "x\n" });
      await s.git("add", "-A");
      await s.git("commit", "-q", "--amend", "--no-edit");
      const remote = await s.git("ls-remote", "origin", `refs/heads/build/${DEMO}`);
      const run = await s.run(PUBLISH);
      expect(run.code).toBe(1);
      expect(lines(run.err)).toEqual([MORE(await head(s), was)]);
      expect(await s.git("ls-remote", "origin", `refs/heads/build/${DEMO}`)).toBe(remote);
      expect(s.ghCalls()).not.toContain("pr create");
    });

    it("refuses a sync task with a resolved conflict until Verify ran again", async () => {
      const { s, was } = await ready();
      await onMain(s, { "a.txt": "theirs\n" });
      await s.git("switch", "-q", "-c", "task-sync");
      await mergeWith(s, { "a.txt": "both\n" });
      await s.git("commit", "-q", "--amend", "-m", "merge: main [T1]");
      await s.git("switch", "-q", `build/${DEMO}`);
      const synced = await s.team("sync", DEMO, "--from", "task-sync");
      expect(synced.out, synced.err).toContain(`RESULT ${DEMO} SYNCED`);
      const run = await s.run(CHECK);
      expect(lines(run.err)).toEqual([MORE(await head(s), was)]);
      await verifyHead(s);
      expect(await s.run(CHECK)).toEqual({ code: 0, out: READY, err: "" });
    });

    it("accepts the lockfile that sync rebuilt", async () => {
      const s = await sandbox();
      await readyRequest(s, { issue: "" });
      await s.git("switch", "-q", `build/${DEMO}`);
      await write(s, { "pnpm-lock.yaml": "ours\n" }, "feat: lock [T1]");
      await verifyHead(s);
      await onMain(s, { "pnpm-lock.yaml": "theirs\n" });
      const env = { TEAM_LOCKFILE_CMD: "echo rebuilt > pnpm-lock.yaml" };
      const synced = await exec("bash", ["scripts/team/request.sh", "sync", DEMO], s.cwd, {
        ...s.env,
        ...env,
        HOME: s.home,
      });
      expect(synced.out, synced.err).toContain(`RESULT ${DEMO} SYNCED`);
      expect(readFileSync(join(s.cwd, "pnpm-lock.yaml"), "utf8")).toBe("rebuilt\n");
      await readyWith(s, LOCK_NOTE);
    });
  });
});

describe("publish --check: more forms of a later fail", () => {
  const OF = [
    ["verify.md", "Verify", "pass", "fail", {}, CHECK],
    [
      "gate-M1-result-r1.md",
      "Gate M1",
      "pass",
      "fail",
      { size: "large" },
      [...CHECK, "--milestone", "M1"],
    ],
    ["walk.md", "Product walk", "pass", "blocked", {}, CHECK],
    ["reviews/request-security-r1.md", "Verdict", "approve", "request_changes", {}, CHECK],
  ] as const;

  describe.each(OF)("%s", (name, label, good, bad, meta, args) => {
    const written = (later: string) => project({ [name]: `${label}: ${good}\n\n${later}\n` }, meta);

    it.each([
      ["a label and a result in two cells", `| ${label} | ${bad} |`],
      [
        "two cells in bold, after a number",
        `| 2 | **${label}** | **${bad.toUpperCase()}** | log |`,
      ],
      ["a label cell with a colon", `| ${label}: | ${bad} (see the log) |`],
      ["an empty checkbox", `- [ ] ${label}: ${bad}`],
      ["a ticked checkbox", `* [x] ${label}: ${bad}`],
      ["a number in brackets", `(1) ${label}: ${bad}`],
      ["a letter and a bracket", `a) ${label}: ${bad}`],
      ["a letter and a full stop", `B. ${label}: ${bad}`],
      ["a letter in brackets", `(c) ${label}: ${bad}`],
    ])("refuses %s", async (_, later) => {
      const run = await (await written(later)).run([...args]);
      expect(run.code, run.out + run.err).toBe(1);
      expect(lines(run.err)).toEqual([expect.stringContaining(`${name} also says "`)]);
    });

    it("accepts a table of checks and sentences that speak of failing", async () => {
      const text = [
        "| Check | Result |",
        "|---|---|",
        `| ${label} | ${good} |`,
        `| ${label} | failures: 0 |`,
        `| Tests of ${label} | fail |`,
        "| a run that must fail | pass |",
        "- [ ] nothing may fail here",
        "a) it did not fail",
        `e.g. ${label}: ${bad}`,
      ].join("\n");
      await expectReady(await written(text), [...args]);
    });
  });
});

describe("publish: the pull request gets the commit that was judged", () => {
  const BRANCH = `refs/heads/build/${DEMO}`;
  const head = (s: Sandbox) => s.git("rev-parse", "HEAD");
  const remote = (s: Sandbox) => s.git("ls-remote", "origin", BRANCH);

  async function ready() {
    const s = await sandbox();
    await readyRequest(s, { issue: "" });
    await s.git("switch", "-q", `build/${DEMO}`);
    const count = join(s.home, "checks");
    const env = { TEAM_CHECK_CMD: `echo run >> '${count}'` };
    return { s, env, checked: () => existsSync(count) };
  }

  /** A commit on origin's copy of the branch that this checkout does not have. */
  async function onGitHub(s: Sandbox, files: Record<string, string>) {
    const was = await head(s);
    put(s.cwd, files);
    await s.git("add", "-A");
    await s.git("commit", "-q", "-m", "feat: on GitHub");
    await s.git("push", "-q", "origin", `HEAD:${BRANCH}`);
    await s.git("reset", "-q", "--hard", was);
  }

  /** GitHub's "Update branch": a merge of the newer main on origin's copy, with `extra` in it. */
  async function updateBranch(s: Sandbox, extra: Record<string, string> = {}) {
    const was = await head(s);
    await s.git("switch", "-q", "main");
    put(s.cwd, { "b.txt": "theirs\n" });
    await s.git("add", "b.txt");
    await s.git("commit", "-q", "-m", "feat: theirs");
    await s.git("push", "-q", "origin", "main");
    await s.git("switch", "-q", `build/${DEMO}`);
    await s.git("merge", "-q", "--no-ff", "--no-commit", "main");
    put(s.cwd, extra);
    await s.git("add", "-A");
    await s.git("commit", "-q", "-m", "Merge branch main");
    await s.git("push", "-q", "origin", `HEAD:${BRANCH}`);
    await s.git("reset", "-q", "--hard", was);
  }

  /** `publish` refused with origin_ahead, and neither side moved; then `sync`. */
  async function refusedThenSync(s: Sandbox, env: Record<string, string>, checked: () => boolean) {
    const before = { local: await head(s), origin: await remote(s) };
    const run = await s.run(PUBLISH, { env });
    expect(run.out, run.err).toBe("REFUSED origin_ahead\n");
    expect(run.err).toContain(`request.sh sync ${DEMO}, then publish again.\n`);
    expect({ local: await head(s), origin: await remote(s) }).toEqual(before);
    expect(checked()).toBe(false);
    expect(s.ghCalls()).toBe("");
    const synced = await s.team("sync", DEMO);
    expect(synced.code, synced.out + synced.err).toBe(0);
    return before;
  }

  it("refuses when origin has a commit more, and after sync asks for Verify (probe 1)", async () => {
    const { s, env, checked } = await ready();
    await onGitHub(s, { "extra.txt": "x\n" });
    const before = await refusedThenSync(s, env, checked);
    const again = await s.run(CHECK);
    expect(again.err).toContain(`was made after verify.md checked ${before.local.slice(0, 12)}`);
  });

  it("works after sync without a new Verify after a clean Update branch", async () => {
    const { s, env, checked } = await ready();
    await updateBranch(s);
    await refusedThenSync(s, env, checked);
    const run = await s.run(PUBLISH);
    expect(run.out, run.err).toBe(`${PR_OK}\n`);
    expect(run.err).toContain("note: main was merged in after Verify and only the check ran on it");
  });

  it("wants Verify again after sync when Update branch also added a file", async () => {
    const { s, env, checked } = await ready();
    await updateBranch(s, { "extra.txt": "x\n" });
    await refusedThenSync(s, env, checked);
    const run = await s.run(PUBLISH);
    expect(run.code).toBe(1);
    expect(run.err).toContain("holds more than a clean merge of main: run Verify again");
    expect(s.ghCalls()).toBe("");
  });

  it("publishes the checked merge when main moved and origin's branch did not", async () => {
    const { s } = await ready();
    const judged = await head(s);
    await updateBranch(s);
    // Only main moved: origin's branch goes back to what this checkout pushed.
    await s.git("push", "-q", "--force", "origin", `${judged}:${BRANCH}`);
    const run = await s.run(PUBLISH);
    expect(run.out, run.err).toBe(`${PR_OK}\n`);
    expect(await s.git("rev-parse", "HEAD^1")).toBe(judged);
    expect(await remote(s)).toContain(await head(s));
  });

  it("leaves origin its commit when both sides have one, and sync says REMOTE_DIVERGED", async () => {
    const { s, env } = await ready();
    await onGitHub(s, { "extra.txt": "x\n" });
    await s.git("commit", "-q", "--allow-empty", "-m", "feat: ours");
    await verifyHead(s);
    const origin = await remote(s);
    const run = await s.run(PUBLISH, { env });
    expect(run.out, run.err).toBe("REFUSED origin_ahead\n");
    const synced = await s.team("sync", DEMO);
    expect(synced.out, synced.err).toContain(`RESULT ${DEMO} REMOTE_DIVERGED`);
    expect(await remote(s)).toBe(origin);
  });

  it("pushes nothing when a commit is made during the check, and keeps it (probe 2)", async () => {
    const { s } = await ready();
    const origin = await remote(s);
    const env = { TEAM_CHECK_CMD: "git commit -q --allow-empty -m 'feat: during the check'" };
    const run = await s.run(PUBLISH, { env });
    expect(run.out, run.err).toBe("REFUSED branch_moved\n");
    expect(run.err).toContain("nothing was pushed");
    expect(await s.git("log", "-1", "--format=%s")).toBe("feat: during the check");
    expect(await remote(s)).toBe(origin);
    expect(s.ghCalls()).not.toContain("pr create");
    const again = await s.run(CHECK);
    expect(again.err).toContain("was made after verify.md checked");
  });

  it.each([
    ["during overlap", "fetch -q --prune origin"],
    ["while publish is still judging", "rev-list --format=%s"],
  ])("hands over the judged commit: a commit made %s is refused", async (_, during) => {
    const { s, env, checked } = await ready();
    const origin = await remote(s);
    const mark = join(s.home, "committed");
    const path = await wrapper(s, "git", [
      `if [[ "$*" == *'${during}'* ]] && [ ! -e '${mark}' ]; then`,
      `  : > '${mark}'; "$REAL" commit -q --allow-empty -m 'feat: meanwhile'`,
      "fi",
    ]);
    const run = await s.run(PUBLISH, { env: { ...env, ...path } });
    expect(run.out, run.err).toBe("REFUSED branch_moved\n");
    expect(checked()).toBe(false);
    expect(await s.git("log", "-1", "--format=%s")).toBe("feat: meanwhile");
    expect(await remote(s)).toBe(origin);
    expect(s.ghCalls()).not.toContain("pr create");
  });

  it("looks for the task commits up to the HEAD it read, not up to the branch", async () => {
    const two = BOARD(ROW("T1", "merged"), ROW("T2", "merged"));
    const s = await project({ "board.md": two });
    const mark = join(s.home, "committed");
    const path = await wrapper(s, "git", [
      `if [[ "$*" == *'rev-list --format=%s'* ]] && [ ! -e '${mark}' ]; then`,
      `  : > '${mark}'; "$REAL" commit -q --allow-empty -m 'feat: b [T2]'`,
      "fi",
    ]);
    const run = await s.run(CHECK, { env: path });
    expect(existsSync(mark)).toBe(true);
    expect(run.err).toContain(`no commit on build/${DEMO} ends in [T2]`);
    expect(run.code).toBe(1);
  });

  it("fails, and hands nothing over, when git cannot read HEAD", async () => {
    const { s } = await ready();
    const path = await wrapper(s, "git", ['[[ "$*" == *"rev-parse -q --verify HEAD" ]] && exit 1']);
    const run = await s.run(PUBLISH, { env: path });
    expect(run.out, run.err).toBe("FAILED git cannot read HEAD\n");
    expect(s.ghCalls()).toBe("");
  });

  describe("a large request, second milestone", () => {
    async function second(pushed: boolean) {
      const s = await sandbox();
      await s.team("new", "demo", "--size", "large");
      const gate = async (m: number) =>
        put(s.request(DEMO), {
          [`gate-M${m}-result-r1.md`]: `Gate M${m}: pass\n${COMMIT(await head(s))}`,
          "pr.md": PR(),
        });
      put(s.cwd, { "a.txt": "a\n" });
      await s.git("add", "a.txt");
      await s.git("commit", "-q", "-m", "feat(web): add a [T1]");
      await gate(1);
      const first = await s.run([...PUBLISH, "--milestone", "M1"]);
      expect(first.out, first.err).toBe(`${PR_OK}\n`);
      const old = await head(s);
      // The squash merge of the pull request, as GitHub makes it.
      await s.git("switch", "-q", "main");
      await s.git("merge", "-q", "--squash", `build/${DEMO}`);
      await s.git("commit", "-q", "-m", "feat: milestone one");
      await s.git("push", "-q", "origin", "main");
      await s.git("switch", "-q", `build/${DEMO}`);
      s.prView("MERGED", old);
      expect((await s.team("next", DEMO)).out).toContain("NEXT_READY");

      await s.git("switch", "-q", "-c", "task-b");
      put(s.cwd, { "b.txt": "b\n" });
      await s.git("add", "b.txt");
      await s.git("commit", "-q", "-m", "feat: b");
      await s.git("switch", "-q", `build/${DEMO}`);
      const hook = join(s.origin, "hooks", "pre-receive");
      if (!pushed) put(s.origin, { "hooks/pre-receive": "#!/bin/sh\nexit 1\n" });
      if (!pushed) chmodSync(hook, 0o755);
      const merged = await s.team("integrate", DEMO, "T2", "task-b", "feat: b");
      expect(merged.out, merged.err).toContain("MERGED");
      rmSync(hook, { force: true });
      expect((await remote(s)).startsWith(pushed ? await head(s) : old)).toBe(true);
      await gate(2);
      return { s, old, args: [...PUBLISH, "--milestone", "M2"] };
    }

    it("publishes the judged commit when integrate had pushed", async () => {
      const { s, args } = await second(true);
      const judged = await head(s);
      const run = await s.run(args);
      expect(run.out, run.err).toBe(`${PR_OK}\n`);
      expect(await remote(s)).toContain(judged);
    });

    it("refuses when that push had failed, and works after sync", async () => {
      const { s, old, args } = await second(false);
      const run = await s.run(args);
      expect(run.out, run.err).toBe("REFUSED origin_ahead\n");
      expect(await remote(s)).toContain(old);
      const synced = await s.team("sync", DEMO);
      expect(synced.code, synced.out + synced.err).toBe(0);
      const again = await s.run(args);
      expect(again.out, again.err).toBe(`${PR_OK}\n`);
      expect(await remote(s)).toContain(await head(s));
    });
  });
});
