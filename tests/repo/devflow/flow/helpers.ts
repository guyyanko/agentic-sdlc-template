// A temporary project for the lifecycle commands: a git checkout on main with a bare origin, a copy
// of the real scripts/team/ (or a stub request.sh), a stub gh and a stub code graph, with or without
// devflow.config.json and a fake Linear. Nothing here reaches GitHub or Linear. Made-up data only.
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { main } from "../../../../scripts/devflow/cli.ts";
import {
  ACME_CONFIG,
  acmeWorld,
  type FakeLinear,
  runCli,
  startFakeLinear,
  uid,
  type World,
} from "../fake/index.ts";

export const KEY = "test-key-not-real";
export const TODAY = "20260105";
export const DEMO = `${TODAY}-demo`;
export const PR_URL = "https://github.com/example/market/pull/7";
export const NOW = new Date("2026-01-10T12:00:00.000Z");
const TEAM = join(import.meta.dirname, "../../../../scripts/team");

export type Ran = { code: number; out: string; err: string };

export function exec(
  program: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (e) => resolve({ code: -1, out, err: `${err}${e.message}` }));
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
  });
}

export function put(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
const script = (path: string, lines: string[]) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/usr/bin/env bash\n${lines.join("\n")}\n`);
  chmodSync(path, 0o755);
};

export type ProjectOptions = {
  /** A request.sh that records its arguments and answers what the test says. */
  stubRequest?: boolean;
  origin?: boolean;
};

/**
 * Turns the folder `cwd` into the project: what is in it is committed on main. The stubs and the
 * bare origin go into `beside`, which must be outside `cwd`.
 */
export async function turnIntoProject(cwd: string, beside: string, o: ProjectOptions = {}) {
  const origin = join(beside, "origin.git");
  const bin = join(beside, "bin");
  const gh = join(beside, "gh");
  const stub = join(beside, "request");
  for (const dir of [bin, gh, stub]) mkdirSync(dir, { recursive: true });

  script(join(bin, "cg-stub.sh"), ['if [ "$1" = "calls-since" ]; then echo 7; fi', "exit 0"]);
  script(join(bin, "gh"), [
    `D=${quoted(gh)}`,
    'echo "$*" >> "$D/calls"',
    'case "$1 $2" in',
    '  "auth status") [ ! -e "$D/signed-out" ]; exit ;;',
    '  "pr view") if [ -f "$D/view" ]; then cat "$D/view"; else echo "no pull requests found" >&2; exit 1; fi ;;',
    `  "pr create") echo "${PR_URL}" ;;`,
    "esac",
    "exit 0",
  ]);

  /** What the programs that the command starts need. */
  const env: Record<string, string> = {
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    TZ: "UTC",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    TEAM_TODAY: TODAY,
    TEAM_CHECK_CMD: "true",
    TEAM_LOADAVG: "0.1 0.1",
    TEAM_POLL_SEC: "1",
    TEAM_CODEGRAPH: join(bin, "cg-stub.sh"),
  };
  const childEnv = { ...env, HOME: beside };

  const git = async (...args: string[]): Promise<string> => {
    const r = await exec("git", args, cwd, childEnv);
    if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.err}`);
    return r.out.trim();
  };

  if (o.stubRequest) {
    script(join(cwd, "scripts/team/request.sh"), [
      `D=${quoted(stub)}`,
      `{ printf '%s\\0' "$@"; printf '\\1\\0'; } >> "$D/calls"`,
      '[ -f "$D/$1.out" ] && cat "$D/$1.out"',
      '[ -f "$D/$1.err" ] && cat "$D/$1.err" >&2',
      'exit "$(cat "$D/$1.code" 2>/dev/null || echo 0)"',
    ]);
  } else {
    cpSync(TEAM, join(cwd, "scripts/team"), { recursive: true });
  }
  put(cwd, { ".gitignore": ".build/\n" });
  await git("init", "-q", "-b", "main");
  await git("add", "-A");
  await git("commit", "-q", "-m", "chore: first");
  if (o.origin !== false) {
    await git("init", "-q", "--bare", "-b", "main", origin);
    await git("remote", "add", "origin", origin);
    await git("push", "-q", "-u", "origin", "main");
  }

  const request = (id: string) => join(cwd, ".build", "requests", id);
  return {
    cwd,
    origin,
    env,
    git,
    /** The real request.sh of the copy. */
    team: (...args: string[]) => exec("bash", ["scripts/team/request.sh", ...args], cwd, childEnv),
    request,
    /** Writes the folder of a request by hand: `meta` and any other files. */
    writeRequest(
      id: string,
      meta: Record<string, string> = {},
      files: Record<string, string> = {},
    ) {
      const all = { id, kind: "feat", size: "small", branch: `build/${id}`, status: "running" };
      const lines = Object.entries({ ...all, ...meta }).map(([k, v]) => `${k}=${v}\n`);
      put(request(id), { meta: lines.join(""), ...files });
    },
    signOut: () => writeFileSync(join(gh, "signed-out"), ""),
    /** What `gh pr view` prints from now on; `base: null` leaves the base branch out. */
    prView: (state: string, headRefOid = "", base: string | null = "main") =>
      writeFileSync(
        join(gh, "view"),
        JSON.stringify({ state, url: PR_URL, headRefOid, baseRefName: base ?? undefined }),
      ),
    ghCalls: () => (existsSync(join(gh, "calls")) ? readFileSync(join(gh, "calls"), "utf8") : ""),
    /** What the stub request.sh answers to one of its commands. */
    answers(name: string, a: { out?: string; err?: string; code?: number }) {
      put(stub, {
        [`${name}.out`]: a.out ?? "",
        [`${name}.err`]: a.err ?? "",
        [`${name}.code`]: `${a.code ?? 0}\n`,
      });
    },
    /** The arguments of each call of the stub request.sh. */
    requestCalls(): string[][] {
      const file = join(stub, "calls");
      if (!existsSync(file)) return [];
      return readFileSync(file, "utf8")
        .split("\u0001\0")
        .slice(0, -1)
        .map((call) => call.split("\0").slice(0, -1));
    },
    /** A branch of another builder on origin that changes `files`, under each of `names`. */
    async otherPushes(names: string[], files: Record<string, string>) {
      const was = await git("symbolic-ref", "--short", "HEAD");
      await git("switch", "-q", "-c", "their-work", "main");
      put(cwd, files);
      await git("add", "-A");
      await git("commit", "-q", "-m", "feat: theirs");
      await git("push", "-q", "origin", ...names.map((n) => `HEAD:refs/heads/build/${n}`));
      await git("switch", "-q", was);
      await git("branch", "-q", "-D", "their-work");
    },
  };
}
export type Project = Awaited<ReturnType<typeof turnIntoProject>>;

/**
 * A request that `publish` and `finish` can work on, made by the real request.sh: one merged task,
 * Verify passed, pr.md filled in, a follow-up and the issue ACME-14. Leaves main checked out.
 */
export async function readyRequest(p: Project, files: Record<string, string> = {}): Promise<void> {
  const made = await p.team("new", "demo");
  if (made.code !== 0) throw new Error(`request.sh new failed: ${made.out}${made.err}`);
  put(p.cwd, { "a.txt": "a\n" });
  await p.git("add", "a.txt");
  await p.git("commit", "-q", "-m", "feat(web): add a [T1]");
  const head = await p.git("rev-parse", "HEAD");
  put(p.request(DEMO), {
    "board.md": `# Board: ${DEMO}\n\n| Task | Title | Group | Status | Rounds | Branch |\n|---|---|---|---|---|---|\n| T1 | add a | G1 | merged | 1 | task-a |\n`,
    "verify.md": `## Summary\nVerify: pass\nCommit: ${head}\n`,
    "pr.md": `## Summary\nAdds a.\n\nRequest: ${DEMO}\n`,
    "follow-ups.md": "- [web] a made-up follow-up\n",
    issue: "ACME-14\n",
    ...files,
  });
  await p.git("switch", "-q", "main");
}

/**
 * A program of the test's own, first on PATH: `body` runs before the real `name`, which it can
 * call as "$REAL". Returns the variables for the run.
 */
export async function wrapper(
  p: Pick<Project, "env">,
  name: string,
  body: string[],
): Promise<{ PATH: string }> {
  const found = await exec("bash", ["-c", `command -v ${name}`], tmpdir(), {
    ...process.env,
    PATH: p.env.PATH,
  });
  const real = found.out.trim();
  if (real === "") throw new Error(`there is no ${name} to wrap`);
  const dir = temp();
  script(join(dir, name), [`REAL=${quoted(real)}`, ...body, 'exec "$REAL" "$@"']);
  return { PATH: `${dir}:${p.env.PATH}` };
}

const temps: string[] = [];
const fakes: FakeLinear[] = [];
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "devflow-flow-")));
  temps.push(dir);
  return dir;
}

/** For afterEach: closes the fakes and removes the folders. */
export async function cleanup(): Promise<void> {
  await Promise.all(fakes.splice(0).map((f) => f.close()));
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export type Sandbox = Project & {
  home: string;
  fake: FakeLinear | null;
  world: World;
  /** `devflow <args>`; `env` adds to or replaces the variables of the run. */
  run(args: string[], o?: { cwd?: string; env?: Record<string, string> }): Promise<Ran>;
};

export async function sandbox(
  o: ProjectOptions & { linear?: boolean; world?: World } = {},
): Promise<Sandbox> {
  const cwd = temp();
  const home = temp();
  const world = o.world ?? acmeWorld();
  let fake: FakeLinear | null = null;
  if (o.linear) {
    fake = await startFakeLinear(world);
    fakes.push(fake);
    put(cwd, { "devflow.config.json": JSON.stringify(ACME_CONFIG) });
  }
  const project = await turnIntoProject(cwd, temp(), o);
  const linearEnv = { DEVFLOW_LINEAR_KEY: KEY, DEVFLOW_ME: `${uid(2, 1)},${uid(2, 2)}` };
  return {
    ...project,
    home,
    fake,
    world,
    run: (args, more = {}) =>
      runCli((argv, io) => main(argv, { ...io, now: () => NOW }), args, {
        ...(fake ? { fake } : {}),
        cwd: more.cwd ?? cwd,
        home,
        env: { ...project.env, ...(o.linear ? linearEnv : {}), ...more.env },
      }),
  };
}
