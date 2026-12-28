import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TITLE } from "../../../../scripts/devflow/flow/publish.ts";
import { cleanup, DEMO, KEY, PR_URL, put, readyRequest, type Sandbox, sandbox } from "./helpers.ts";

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
};

/** A ready small request written by hand on its branch, with a request.sh that only records. */
async function project(
  files: Files = {},
  meta: Record<string, string> = {},
  o: { linear?: boolean } = {},
) {
  const s = await sandbox({ stubRequest: true, ...o });
  await s.git("switch", "-q", "-c", `build/${DEMO}`);
  const all = Object.entries({ ...FILES, ...files }).flatMap(([name, text]) =>
    text === null ? [] : [[name, text]],
  );
  s.writeRequest(DEMO, meta, Object.fromEntries(all));
  s.answers("pr", { out: `RESULT ${DEMO} PR_OPEN ${PR_URL}\n` });
  s.answers("overlap", { out: "RESULT overlap OK branches=0 shared=0\n" });
  return s;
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
      "a fail that stands in a code block",
      { "verify.md": "Verify: pass\n```\nVerify: fail\n```\n" },
    ],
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
  async function dated(time: string, log: string | null = LOG) {
    const s = await project(log === null ? {} : { log });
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
    ["of a request without a log", "2020-01-01T00:00:00Z", null],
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
    const s = await project();
    mkdirSync(join(s.request(DEMO), "log"));
    await expectNotReady(s, ["log cannot be read"]);
  });

  it("refuses when tasks/ cannot be read", async () => {
    const s = await project({ tasks: "not a folder" });
    await expectNotReady(s, ["tasks/ cannot be read"]);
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
  it("runs overlap, then pr with the title and pr.md of the request folder", async () => {
    const s = await project();
    const run = await s.run(PUBLISH);
    expect(run).toEqual({ code: 0, out: `${PR_OK}\n`, err: "" });
    const pr = join(s.request(DEMO), "pr.md");
    expect(s.requestCalls()).toEqual([
      ["overlap", DEMO],
      ["pr", DEMO, "--title", TITLE_TEXT, "--body-file", pr],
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
