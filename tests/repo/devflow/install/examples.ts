// One or more examples of every command the help text names, and a rig that runs them against the
// fake. limits.test.ts and key-sweep.test.ts both work from this list.
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HELP, LINEAR_HELP, main } from "../../../../scripts/devflow/cli.ts";
import {
  ACME_CONFIG,
  acmeWorld,
  makeProject,
  runCli,
  startFakeLinear,
  uid,
  type World,
} from "../fake/index.ts";
import { DEMO, put, readyRequest, turnIntoProject } from "../flow/helpers.ts";

export type Kind =
  /** One answer line. */
  | "write"
  /** A list of at most `limits.listItems` lines, and how many are left. */
  | "list"
  /** A few lines, or a block of text from Linear, or the path of a file. */
  | "text";
export type Example = {
  command: string;
  args: string[];
  kind: Kind;
  /** Commands run first, to set the example up. */
  before?: string[][];
};

const linear = (command: string, rest: string[], kind: Kind, before?: string[][]): Example => ({
  command: `linear ${command}`,
  args: ["linear", command, ...rest],
  kind,
  ...(before ? { before: before.map((b) => ["linear", ...b]) } : {}),
});

export const EXAMPLES: Example[] = [
  { command: "check", args: ["check"], kind: "write" },
  { command: "install", args: ["install", "target"], kind: "write" },
  linear("board", [], "list"),
  linear("board", ["mine"], "list"),
  linear("board", ["inflight"], "list"),
  linear("board", ["needs"], "list"),
  linear("next", [], "list"),
  linear("show", ["ACME-14"], "text"),
  linear("show", ["ACME-14", "Plan"], "text"),
  linear("show", ["ACME-13", "body"], "text"),
  linear("find", ["work"], "list"),
  linear("claim", ["ACME-14", "--kind", "feat", "--size", "small", "--area", "web"], "write"),
  linear(
    "new",
    ["A title ".repeat(20).trim(), "--type", "task", "--body", "big.md", "--blocked-by", "ACME-3"],
    "write",
  ),
  linear(
    "set",
    ["ACME-14", "state=In Progress", "+web", "-db", "assignee=me", "section=design.md"],
    "write",
  ),
  linear("set", ["ACME-14", "body={saved}"], "write", [["show", "ACME-14", "body"]]),
  linear("set", ["ACME-14", "state=In Review", "blocked-by=ACME-3"], "write"),
  linear("comment", ["ACME-14", "big.md"], "write"),
  linear("doc", ["get", "ACME-14", "Notes", "got.md"], "write"),
  linear("doc", ["get", "Harbor", "Plan", "got.md"], "write"),
  linear("doc", ["put", "ACME-14", "Fresh", "notes.md"], "write"),
  linear("doc", ["put", "Harbor", "Plan", "{saved}"], "write", [
    ["doc", "get", "Harbor", "Plan", "got.md"],
  ]),
  linear("project", ["create", "Pier", "--body", "notes.md"], "write"),
  linear("project", ["update", "Harbor", "notes.md", "--health", "atRisk"], "write"),
  linear("project", ["milestones", "Harbor"], "list"),
  linear("project", ["milestone", "Harbor", "M3", "--date", "2099-12-31"], "write"),
  linear("project", ["complete", "Lagoon"], "write"),
  linear("setup", ["--check"], "list"),
  linear("setup", [], "write"),
  // The lifecycle commands get a git project, made when the first of them runs: see `lifecycle`.
  { command: "look", args: ["look"], kind: "text" },
  { command: "status", args: ["status"], kind: "text" },
  { command: "read", args: ["read", `${DEMO}/verify`], kind: "text" },
  { command: "prompt", args: ["prompt", "verify", DEMO], kind: "text" },
  {
    command: "start",
    args: "start other --kind feat --size small --issue ACME-14 --area web".split(" "),
    kind: "text",
  },
  { command: "publish", args: ["publish", DEMO, "--title", "feat(web): add a"], kind: "write" },
  { command: "finish", args: ["finish", DEMO], kind: "text" },
];

const LIFECYCLE = ["look", "status", "read", "prompt", "start", "publish", "finish"];

/**
 * A git project with an origin, the request `DEMO` ready for its pull request and much to say:
 * long items for the person, a long backlog and more open branches than `look` lists. `publish`
 * and `finish` run on the request's branch with ACME-14 as it would then be.
 */
async function lifecycle(command: string, cwd: string, home: string, world: World) {
  const project = await turnIntoProject(cwd, join(home, "sandbox"));
  const long = " and a very long made-up line".repeat(12);
  await readyRequest(project, {
    "needs-user.md": `- [ ] Decide${long}\n`.repeat(15),
  });
  writeFileSync(join(cwd, ".build/backlog.md"), `- [web] an idea${long}\n`.repeat(40));
  // Two lines each in `look`, so more than it lists; more branches only make each run slower.
  const others = Array.from({ length: 11 }, (_, i) => `20260101-other-work-${i + 10}`);
  await project.otherPushes(others, { "apps/web/theirs.txt": "theirs\n" });
  if (command === "prompt") {
    const repo = join(import.meta.dirname, "../../../..");
    for (const name of [".claude/skills/build/prompts.md", ".claude/agents", "docs/process"]) {
      cpSync(join(repo, name), join(cwd, name), { recursive: true });
    }
    put(project.request(DEMO), {
      "plan.md": "## Summary\nA plan.\n",
      "notes.md": `## All\n${"A made-up note.\n".repeat(200)}`,
    });
  }
  if (command === "prompt" || command === "publish" || command === "finish") {
    await project.git("switch", "-q", `build/${DEMO}`);
    if (command === "prompt") return project.env;
    const at = command === "publish" ? "In Progress" : "In Review";
    const state = world.states.find((s) => s.name === at);
    if (!state) throw new Error(`no state ${at}`);
    Object.assign(issue(world, 14), { stateId: state.id, assigneeId: world.viewerId });
    if (command === "finish") project.prView("MERGED", await project.git("rev-parse", "HEAD"));
  }
  return project.env;
}

/** The commands that may still be stubs; no other example is ever left out. */
export const STUBS = ["start", "publish", "finish"];

/** The command names of the two help texts, as `check` or `linear board`. */
export function commandNames(help = HELP, linearHelp = LINEAR_HELP): string[] {
  const names = (text: string, pattern: RegExp) =>
    text.split("\n").flatMap((line) => pattern.exec(line)?.[1] ?? []);
  const all = [
    ...names(help, /^ {2}devflow ([a-z]+)/).filter((n) => n !== "linear"),
    ...names(linearHelp, /^ {2}([a-z]+)/).map((n) => `linear ${n}`),
  ];
  return [...new Set(all)];
}

/** A command another task has not built yet says so, and only then is it left out. */
export const notBuilt = (run: { out: string }) => run.out === "FAILED not built yet\n";

/**
 * `{saved}` in an argument is the file that a command run before saved a text to. It is changed
 * here, as an agent would change it, and that same file is sent.
 */
export function withSaved(cwd: string, args: string[], before: { out: string }[]): string[] {
  if (!args.some((a) => a.includes("{saved}"))) return args;
  const file = before
    .flatMap((r) => /^full text: (.+)$|^OK .+ saved to (.+) \(\d+ characters\)$/m.exec(r.out) ?? [])
    .filter((found) => found !== undefined)
    .at(-1);
  if (file === undefined) throw new Error("no command before saved a file");
  writeFileSync(resolve(cwd, file), BIG.replace("## Plan", "## Spec"));
  return args.map((a) => a.replace("{saved}", file));
}

export const BIG = `## Plan\n\n${"A line of made-up words in a long description.\n".repeat(2200)}`;

/** The documents the `doc` examples fetch: "Notes" on ACME-14 and "Plan" in Harbor. */
export function addDocuments(world: World, notes: string, plan: string = notes): void {
  const document = (
    n: number,
    title: string,
    content: string,
    at: Partial<World["documents"][number]>,
  ) => ({
    id: uid(10, n),
    title,
    content,
    projectId: null,
    issueId: null,
    creatorId: world.viewerId,
    createdAt: "2026-01-05T09:00:00.000Z",
    updatedAt: "2026-01-05T09:00:00.000Z",
    archivedAt: null,
    ...at,
  });
  world.documents.push(
    document(1, "Notes", notes, { issueId: uid(8, 14) }),
    document(2, "Plan", plan, { projectId: uid(6, 1) }),
  );
}

export const issue = (world: World, number: number) => {
  const found = world.issues.find((i) => i.number === number);
  if (!found) throw new Error(`no issue ${number}`);
  return found;
};

export async function rig(world: World = acmeWorld(), env: Record<string, string> = {}) {
  const fake = await startFakeLinear(world);
  const { cwd, home } = makeProject({ config: ACME_CONFIG });
  const put = (name: string, text: string) => writeFileSync(join(cwd, name), text);
  put("notes.md", "Some made-up notes.\n");
  put("design.md", "## Design\n\nA made-up design.\n");
  put("big.md", BIG.replace("## Plan", "## Spec"));
  mkdirSync(join(cwd, "target/.git"), { recursive: true });
  const all = { DEVFLOW_ME: world.me.join(","), ...env };
  let prepared = false;
  return {
    world,
    fake,
    /** A test may change these between two runs. */
    env: all as Record<string, string>,
    cwd,
    home,
    /** The key as the file a person would make. */
    keyFile(key: string): string {
      const path = join(home, ".config/devflow/linear.key");
      mkdirSync(join(home, ".config/devflow"), { recursive: true });
      writeFileSync(path, `${key}\n`);
      chmodSync(path, 0o600);
      return path;
    },
    run: async (args: string[]) => {
      const [name = ""] = args;
      if (!prepared && LIFECYCLE.includes(name) && !args.includes("--help")) {
        prepared = true;
        Object.assign(all, await lifecycle(name, cwd, home, world));
      }
      return runCli(main, args, { fake, cwd, home, env: all });
    },
  };
}

export { acmeWorld, uid, type World };
