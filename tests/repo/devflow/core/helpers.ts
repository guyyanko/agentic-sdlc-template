// Temporary projects, homes and contexts for the devflow core tests. Made-up data only.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Ctx, createContext } from "../../../../scripts/devflow/core/context.ts";

export const KEY = "test-key-not-real";
/** Text shaped like a real Linear key, joined here so that no scanner takes it for one. */
export const SHAPED = ["lin", "api", "x".repeat(40)].join("_");

export const EXAMPLE = join(
  import.meta.dirname,
  "../../../../scripts/devflow/devflow.config.example.json",
);

const temps: string[] = [];

export function temp(base: string = tmpdir()): string {
  mkdirSync(base, { recursive: true });
  const dir = realpathSync(mkdtempSync(join(base, "devflow-test-")));
  temps.push(dir);
  return dir;
}

export function cleanup(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function put(path: string, text: string | Buffer, mode?: number): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (mode !== undefined) chmodSync(path, mode);
  return path;
}

export const minimal = () => ({
  version: 1,
  name: "acme-app",
  linear: {
    team: "ACME",
    states: {
      backlog: "Backlog",
      todo: "Todo",
      inProgress: "In Progress",
      inReview: "In Review",
      done: "Done",
    },
    labels: {
      types: { request: "request", workPackage: "work-package", needsYou: "needs-you" },
    },
  },
});

export function project(config: object = minimal()): string {
  const root = temp();
  put(join(root, "devflow.config.json"), JSON.stringify(config));
  return root;
}

export function home(key: string | null = KEY, mode = 0o600): string {
  const dir = temp();
  if (key !== null) put(join(dir, ".config/devflow/linear.key"), `${key}\n`, mode);
  return dir;
}

export type Captured = Ctx & { lines: string[]; errors: string[] };

export function context(
  cwd: string = project(),
  env: NodeJS.ProcessEnv = { HOME: home() },
): Captured {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx = createContext(
    { cwd, env, out: (l) => lines.push(l), err: (l) => errors.push(l) },
    true,
    () => {},
  );
  return Object.assign(ctx, { lines, errors });
}

/** What the function throws, so its message and fields can be checked. */
export function thrown(fn: () => unknown): Error & { details?: string[] } {
  try {
    fn();
  } catch (e) {
    return e as Error;
  }
  throw new Error("nothing was thrown");
}
