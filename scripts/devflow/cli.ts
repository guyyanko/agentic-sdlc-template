// The devflow command line: finds the command, gives it its context and turns what it throws into
// one answer line and an exit code.
// Run with Node 24: node scripts/devflow/cli.ts --help
import { command as check } from "./commands/check.ts";
import { command as install } from "./commands/install.ts";
import { type Command, createContext, type Io } from "./core/context.ts";
import { knownKeys } from "./core/key.ts";
import { answer, Refusal, redact, UsageError } from "./core/output.ts";
import { command as board } from "./linear/commands/board.ts";
import { command as claim } from "./linear/commands/claim.ts";
import { command as comment } from "./linear/commands/comment.ts";
import { command as doc } from "./linear/commands/doc.ts";
import { command as find } from "./linear/commands/find.ts";
import { command as create } from "./linear/commands/new.ts";
import { command as next } from "./linear/commands/next.ts";
import { command as project } from "./linear/commands/project.ts";
import { command as set } from "./linear/commands/set.ts";
import { command as setup } from "./linear/commands/setup.ts";
import { command as show } from "./linear/commands/show.ts";
import { flushQueue } from "./linear/queue.ts";

export type { Io };

export const HELP = `devflow: the project board for agents, in short answers
  devflow check                 is the key there, does Linear answer, who am I
  devflow linear <command>      read and change the Linear board
  devflow install DIR           copy this tool into a project, or update it there
Help: devflow linear --help, or any command with --help
Answers: OK, REFUSED or FAILED on one line. Exit codes: 0 ok, 1 refused or failed, 2 usage`;

export const LINEAR_HELP = `devflow linear <command>        (text always comes from a FILE)
  board [mine|inflight|needs]   one line per issue
  next                          the next issue to pick up, with reasons
  show ID [SECTION|body]        one issue, one "## Section", or the description in a file
  find WORDS                    search the local copy
  claim ID --kind K [--size S] --area A,B [--again]
  new "TITLE" --type T [--parent ID] [--project P] [--milestone M] [--priority P] [--body FILE]
      [--kind K] [--size S] [--area A,B] [--label L] [--blocked-by ID]
  set ID [state="..."] [+label] [-label] [blocked-by=ID] [assignee=me|none]
      [body=FILE | section=FILE]
  comment ID FILE
  doc get|put PROJECT|ID "TITLE" FILE
  project create "NAME" [--body FILE]
  project update "NAME" FILE [--health onTrack|atRisk|offTrack]
  project milestones "NAME"
  project milestone "NAME" "TITLE" [--date YYYY-MM-DD]
  project complete "NAME"
  setup [--check]               create missing labels; never rename or remove`;

const TOP = new Map<string, Command>([
  ["check", check],
  ["install", install],
]);
const LINEAR = new Map<string, Command>([
  ["board", board],
  ["next", next],
  ["show", show],
  ["find", find],
  ["claim", claim],
  ["new", create],
  ["set", set],
  ["comment", comment],
  ["doc", doc],
  ["project", project],
  ["setup", setup],
]);

const hideKeys = (line: string, keys: Iterable<string>) =>
  [...keys].reduce((l, key) => redact(l, key), redact(line, null));

const wantsHelp = (args: string[]) => args.includes("--help") || args.includes("-h");

/** Returns the exit code; never exits. Every line of both streams is redacted. */
export async function main(argv: string[], io: Io): Promise<number> {
  const keys = new Set<string>();
  const direct = io.env.DEVFLOW_LINEAR_KEY?.trim();
  if (direct) keys.add(direct);
  const hide = (line: string) => hideKeys(line, keys);
  const safe: Io = {
    ...io,
    out: (line) => io.out(hide(line)),
    err: (line) => io.err(hide(line)),
  };
  const print = (text: string, to: (line: string) => void) => {
    for (const line of text.split("\n")) to(line);
  };

  const inLinear = argv[0] === "linear";
  const [name, ...args] = inLinear ? argv.slice(1) : argv;
  const help = inLinear ? LINEAR_HELP : HELP;
  if (name === "--help" || name === "-h" || (name === undefined && !inLinear)) {
    print(help, safe.out);
    return 0;
  }
  const command = name === undefined ? undefined : (inLinear ? LINEAR : TOP).get(name);
  if (command === undefined) {
    print(help, safe.err);
    return 2;
  }
  if (wantsHelp(args)) {
    print(command.usage, safe.out);
    return 0;
  }

  try {
    const ctx = createContext(safe, command.needsConfig, (key) => keys.add(key));
    if (command.live) await flushQueue(ctx);
    await command.run(ctx, args);
    return 0;
  } catch (error) {
    // The error may quote a key this run never asked for, so look for all of them.
    for (const key of knownKeys(io.env, io.cwd)) keys.add(key);
    const message = error instanceof Error ? error.message : String(error);
    const line = (text: string) => answer(hide(text));
    if (error instanceof UsageError) {
      safe.err(line(message));
      print(command.usage, safe.err);
      return 2;
    }
    if (error instanceof Refusal) {
      for (const detail of error.details) safe.err(line(detail));
      safe.out(line(`REFUSED ${message}`));
      return 1;
    }
    const known = error instanceof Error && ["Failure", "LinearError"].includes(error.name);
    safe.out(line(known ? `FAILED ${message}` : `FAILED unexpected: ${message}`));
    return 1;
  }
}

if (import.meta.main) {
  // A reader that stops early (head) is not a failure.
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  // Last resort: an error outside any command still prints no stack and no key.
  process.on("uncaughtException", (error) => {
    const message = error instanceof Error ? error.message : String(error);
    // Redacted before it is cut to one answer line.
    const line = hideKeys(`FAILED unexpected: ${message}`, knownKeys(process.env, process.cwd()));
    process.stdout.write(`${answer(line)}\n`);
    process.exit(1);
  });
  process.exitCode = await main(process.argv.slice(2), {
    cwd: process.cwd(),
    env: process.env,
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  });
}
