// A made-up project, home and fake Linear for the write commands.
import { spawn } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import {
  acmeWorld,
  type FakeLinear,
  makeProject,
  runCli,
  startFakeLinear,
  uid,
  type World,
} from "../fake/index.ts";

export const KEY = "test-key-not-real";
/** Text shaped like a real Linear key, joined here so that no scanner takes it for one. */
export const SHAPED = ["lin", "api", "x".repeat(40)].join("_");
export const CLI = join(import.meta.dirname, "../../../../scripts/devflow/cli.ts");
export const ADA = uid(2, 1);
export const ADA_SECOND = uid(2, 2);
export const GRACE = uid(2, 3);

export type Run = { code: number; out: string; err: string };
export type Rig = {
  fake: FakeLinear;
  world: World;
  cwd: string;
  home: string;
  env: Record<string, string>;
  run(...args: string[]): Promise<Run>;
  /** The same with nothing listening at Linear's address. */
  away(...args: string[]): Promise<Run>;
  /** A process of its own, so that two can run at once and one can be stopped. */
  child(...args: string[]): { done: Promise<Run>; kill(): void };
  /** The same from another checkout, with the same home. */
  childIn(checkout: string, ...args: string[]): { done: Promise<Run>; kill(): void };
  file(name: string, text: string): string;
  stateFile(name: string): string;
  state<T>(name: string): T;
  /** The names of the writes the fake was asked for, in order. */
  writes(): string[];
  issue(number: number): World["issues"][number];
};

const WRITES = new Set([
  "WriteIssueCreate",
  "WriteIssueUpdate",
  "WriteCommentCreate",
  "WriteRelationCreate",
]);

/** The limit of a request. Long, so that a busy computer fails no request that should succeed. */
const LIMIT_MS = "5000";
/** The limit of a command that is to meet a timeout, so that the test does not wait long for it. */
const TIMEOUT_FAULT_MS = "1500";

/** Every answer is one line of at most 200 characters. */
function oneAnswer(run: Run): Run {
  if (run.out !== "") {
    const lines = run.out.replace(/\n$/, "").split("\n");
    expect(lines).toHaveLength(1);
    expect(Array.from(lines[0] as string).length).toBeLessThanOrEqual(200);
  }
  return run;
}

export async function rig(): Promise<Rig> {
  const world = acmeWorld();
  const fake = await startFakeLinear(world);
  const { cwd, home } = makeProject();
  const env = {
    DEVFLOW_LINEAR_KEY: KEY,
    DEVFLOW_ME: `${ADA},${ADA_SECOND}`,
    DEVFLOW_TIMEOUT_MS: LIMIT_MS,
  };
  // A timeout fault shortens the limit until the next command has run. A limit that a test chose
  // itself stays.
  const fail = fake.fail;
  fake.fail = (fault) => {
    if (fault.kind.startsWith("timeout") && env.DEVFLOW_TIMEOUT_MS === LIMIT_MS) {
      env.DEVFLOW_TIMEOUT_MS = TIMEOUT_FAULT_MS;
    }
    fail(fault);
  };
  const stateFile = (name: string) => join(home, ".local/state/devflow/acme-app", `${name}.json`);
  const run = async (args: string[], on?: FakeLinear) => {
    const done = await runCli(main, ["linear", ...args], { fake: on, cwd, home, env });
    if (env.DEVFLOW_TIMEOUT_MS === TIMEOUT_FAULT_MS) env.DEVFLOW_TIMEOUT_MS = LIMIT_MS;
    return oneAnswer(done);
  };

  const childIn = (checkout: string, ...args: string[]) => {
    const proc = spawn(process.execPath, [CLI, "linear", ...args], {
      cwd: checkout,
      env: { ...env, HOME: home, DEVFLOW_LINEAR_URL: fake.url },
    });
    let out = "";
    let err = "";
    proc.stdout.on("data", (chunk) => {
      out += chunk;
    });
    proc.stderr.on("data", (chunk) => {
      err += chunk;
    });
    const done = new Promise<Run>((resolve) =>
      proc.on("close", (code) => resolve({ code: code ?? -1, out, err })),
    );
    return { done, kill: () => void proc.kill("SIGKILL") };
  };

  return {
    fake,
    world,
    childIn,
    cwd,
    home,
    env,
    run: (...args) => run(args, fake),
    away: (...args) => run(args),
    child: (...args) => childIn(cwd, ...args),
    file(name, text) {
      writeFileSync(join(cwd, name), text);
      return name;
    },
    stateFile,
    state<T>(name: string): T {
      try {
        return JSON.parse(readFileSync(stateFile(name), "utf8")) as T;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [] as T;
        throw e;
      }
    },
    writes: () => fake.requests.map((r) => r.operation).filter((o) => WRITES.has(o)),
    issue: (number) => {
      const found = world.issues.find((i) => i.number === number);
      if (!found) throw new Error(`no issue ${number}`);
      return found;
    },
  };
}

export const mode = (path: string) => statSync(path).mode & 0o777;

/** Waits until `seen` is true, for at most some seconds. */
export async function until(seen: () => boolean): Promise<void> {
  const end = Date.now() + 4000;
  while (!seen()) {
    if (Date.now() > end) throw new Error("it did not happen");
    await new Promise((done) => setTimeout(done, 10));
  }
}
