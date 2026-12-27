// Runs the command line against the fake, in temporary folders, with an environment of its own.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FakeLinear } from "./server.ts";

export type Io = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  out(line: string): void;
  err(line: string): void;
  now?(): Date;
  newId?(): string;
};
export type Main = (argv: string[], io: Io) => Promise<number>;

/** An address on this computer where nothing listens. */
async function closedAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}/graphql`;
}

export async function runCli(
  main: Main,
  args: string[],
  o: { fake?: FakeLinear; cwd: string; home: string; env?: Record<string, string> },
): Promise<{ code: number; out: string; err: string }> {
  // Nothing of this computer's environment gets in, and the address cannot be chosen by a test,
  // so no test can reach the real Linear.
  const env = {
    HOME: o.home,
    XDG_CONFIG_HOME: join(o.home, ".config"),
    XDG_STATE_HOME: join(o.home, ".local", "state"),
    ...o.env,
    DEVFLOW_LINEAR_URL: o.fake?.url ?? (await closedAddress()),
  };
  let out = "";
  let err = "";
  const code = await main(args, {
    cwd: o.cwd,
    env,
    out: (line) => {
      out += `${line}\n`;
    },
    err: (line) => {
      err += `${line}\n`;
    },
  });
  return { code, out, err };
}

const made: string[] = [];

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

/** The settings of a project that uses the made-up team. */
export const ACME_CONFIG = {
  version: 1,
  name: "acme-app",
  linear: {
    team: "ACME",
    workspace: "acme",
    states: {
      backlog: "Backlog",
      todo: "Todo",
      inProgress: "In Progress",
      inReview: "In Review",
      done: "Done",
    },
    labels: {
      types: {
        request: "request",
        workPackage: "work-package",
        needsYou: "needs-you",
        task: "task",
      },
      kinds: { feat: "feat", "bug-fix": "bug-fix" },
      sizes: { small: "small", medium: "medium", large: "large" },
      areas: { web: "web", db: "db" },
    },
    projects: { ignore: [], requiredFor: ["workPackage"] },
  },
};

/** A project folder with its settings file, and an empty home folder. Removed by cleanup(). */
export function makeProject(o: { config?: object } = {}): { cwd: string; home: string } {
  const cwd = tempDir("devflow-project-");
  const home = tempDir("devflow-home-");
  writeFileSync(join(cwd, "devflow.config.json"), JSON.stringify(o.config ?? ACME_CONFIG, null, 2));
  return { cwd, home };
}

export function cleanup(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}
