import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HELP, LINEAR_HELP, main } from "../../../../scripts/devflow/cli.ts";
import type { Command } from "../../../../scripts/devflow/core/context.ts";
import { cleanup, temp } from "./helpers.ts";

afterAll(cleanup);

const EXPECTED = `devflow: a request from start to finish, and the project board, in short answers
  devflow look [ID]             can I start here; with ID: what others change too
  devflow start SLUG --kind K --size S [--issue ID --area A,B]
  devflow status [ID]           open requests, what waits for the person, the backlog
  devflow read ID/T3|DOC [SECTION]   one section of a file: a Summary, or a part of a document
  devflow prompt NAME ID [T3]   write an agent's whole prompt to a file; no NAME: the names
  devflow publish ID --title T  check that it is ready, then open the pull request
  devflow finish ID             after the merge: close it and move its follow-ups
  devflow check                 is the key there, does Linear answer, who am I
  devflow linear <command>      read and change the Linear board
  devflow install DIR           copy this tool into a project, or update it there
Help: devflow linear --help, or any command with --help
Answers: OK, REFUSED or FAILED on one line. Exit codes: 0 ok, 1 refused or failed, 2 usage`;

const EXPECTED_LINEAR = `devflow linear <command>        (text always comes from a FILE)
  board [mine|inflight|needs]   one line per issue
  next                          the next issue to pick up, with reasons
  show ID [SECTION|body]        one issue, one "## Section", or the description in a file
  find WORDS                    search the local copy
  claim ID --kind K [--size S] --area A,B [--again]
  new "TITLE" --type T [--parent ID] [--project P] [--milestone M] [--priority P] [--body FILE]
      [--kind K] [--size S] [--area A,B] [--label L] [--blocked-by ID]
  set ID [state="..."] [+label] [-label] [blocked-by=ID] [assignee=me|none]
      [body=FILE | section=FILE] [from=STATE,...]
  comment ID FILE
  doc get|put PROJECT|ID "TITLE" FILE
  project create "NAME" [--body FILE]
  project start "NAME"
  project update "NAME" FILE [--health onTrack|atRisk|offTrack]
  project milestones "NAME"
  project milestone "NAME" "TITLE" [--date YYYY-MM-DD]
  project complete "NAME"
  setup [--check]               create missing labels; never rename or remove`;

/** No settings file, no key and no network: a bare folder and an empty environment. */
async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const dir = temp();
  const code = await main(argv, {
    cwd: dir,
    env: { HOME: dir },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const NAMES = [
  "board",
  "next",
  "show",
  "find",
  "claim",
  "new",
  "set",
  "comment",
  "doc",
  "project",
  "setup",
];
const LIFECYCLE = ["look", "start", "status", "read", "prompt", "publish", "finish"];
const COMMANDS = [
  ...LIFECYCLE.map((n) => [n, `flow/${n}.ts`, [n]]),
  ["check", "commands/check.ts", ["check"]],
  ["install", "commands/install.ts", ["install"]],
  ...NAMES.map((n) => [n, `linear/commands/${n}.ts`, ["linear", n]]),
] as [string, string, string[]][];
const source = (file: string) => join(import.meta.dirname, "../../../../scripts/devflow", file);

describe("help", () => {
  it("has the two texts word for word", () => {
    expect(HELP).toBe(EXPECTED);
    expect(LINEAR_HELP).toBe(EXPECTED_LINEAR);
  });

  it.each([[[]], [["--help"]], [["-h"]]])("prints the short help for %j", async (argv) => {
    expect(await run(argv)).toEqual({ code: 0, out: EXPECTED, err: "" });
  });

  it.each(["--help", "-h"])("prints the linear help for linear %s", async (flag) => {
    expect(await run(["linear", flag])).toEqual({ code: 0, out: EXPECTED_LINEAR, err: "" });
  });

  it("stays within 15 and 30 lines of at most 100 characters", () => {
    expect(HELP.split("\n").length).toBeLessThanOrEqual(15);
    expect(LINEAR_HELP.split("\n").length).toBeLessThanOrEqual(30);
    for (const line of `${HELP}\n${LINEAR_HELP}`.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(100);
    }
  });

  it.each(COMMANDS)(
    "prints the usage of %s, within 100 characters a line",
    async (_, file, argv) => {
      const { command } = (await import(source(file))) as { command: Command };
      expect(await run([...argv, "x", "--help"])).toEqual({ code: 0, out: command.usage, err: "" });
      expect(await run([...argv, "-h"])).toEqual({ code: 0, out: command.usage, err: "" });
      for (const line of command.usage.split("\n")) expect(line.length).toBeLessThanOrEqual(100);
    },
  );

  it("gives every command that is still a stub its line of the help text as usage", async () => {
    for (const [name, file] of COMMANDS) {
      if (!readFileSync(source(file), "utf8").includes('"not built yet"')) continue;
      const { command } = (await import(source(file))) as { command: Command };
      const help = NAMES.includes(name) ? EXPECTED_LINEAR : EXPECTED;
      const start = NAMES.includes(name) ? `  ${name} ` : `  devflow ${name} `;
      const lines = help.split("\n");
      const own = lines.filter((line, i) => {
        if (`${line} `.startsWith(start)) return true;
        return line.startsWith("      ") && `${lines[i - 1]} `.startsWith(start);
      });
      expect(command.usage, name).toBe(own.join("\n"));
    }
  });

  it.each([
    [["nothing"]],
    [["linear", "nothing"]],
    [["linear"]],
    [["linear", "check"]],
    [["board"]],
    [["constructor"]],
    [["nothing", "--help"]],
  ])("answers %j with usage on stderr and exit 2", async (argv) => {
    const expected = argv[0] === "linear" ? EXPECTED_LINEAR : EXPECTED;
    expect(await run(argv)).toEqual({ code: 2, out: "", err: expected });
  });
});
