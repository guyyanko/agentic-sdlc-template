// Runs the read commands against the fake, with a pinned clock. Made-up data only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import {
  ACME_CONFIG,
  acmeWorld,
  cleanup,
  type FakeLinear,
  type Main,
  makeProject,
  runCli,
  startFakeLinear,
  uid,
  type World,
} from "../fake/index.ts";

export { ACME_CONFIG, uid };
export const KEY = "test-key-not-real";

export type Issue = World["issues"][number];

const fakes: FakeLinear[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
  cleanup();
});

export type Setup = {
  fake: FakeLinear;
  world: World;
  cwd: string;
  home: string;
  /** The clock of the next command. */
  clock: Date;
  run(args: string, env?: Record<string, string>): Promise<Result>;
  /** The same, with nothing listening at Linear's address. */
  down(args: string): Promise<Result>;
};
export type Result = { code: number; out: string; err: string; lines: string[] };

export async function setup(o: { config?: object; world?: World } = {}): Promise<Setup> {
  const fake = await startFakeLinear(o.world ?? acmeWorld());
  fakes.push(fake);
  const { cwd, home } = makeProject({ config: o.config ?? ACME_CONFIG });
  const clocked: Main = (argv, io) => main(argv, { ...io, now: () => s.clock });
  const call = async (args: string, linear?: FakeLinear, env: Record<string, string> = {}) => {
    const result = await runCli(clocked, args.split(" "), {
      ...(linear ? { fake: linear } : {}),
      cwd,
      home,
      env: { DEVFLOW_LINEAR_KEY: KEY, DEVFLOW_ME: fake.world.me.join(","), ...env },
    });
    return { ...result, lines: result.out.split("\n").slice(0, -1) };
  };
  const s: Setup = {
    fake,
    world: fake.world,
    cwd,
    home,
    clock: new Date("2026-01-10T12:00:00.000Z"),
    run: (args, env) => call(args, fake, env),
    down: (args) => call(args),
  };
  return s;
}

export function issue(world: World, number: number): Issue {
  const found = world.issues.find((i) => i.number === number);
  if (!found) throw new Error(`no issue ${number}`);
  return found;
}

/** One more issue, like ACME-14 (free, in M1, a work package) but for what is changed. */
export function add(world: World, number: number, change: Partial<Issue> = {}): Issue {
  const made: Issue = {
    ...issue(world, 14),
    id: uid(8, number),
    number,
    title: `Made-up work ${number}`,
    sortOrder: 1000 + number,
    ...change,
  };
  world.issues.push(made);
  return made;
}

export const state = (world: World, name: string) => {
  const found = world.states.find((s) => s.name === name);
  if (!found) throw new Error(`no state ${name}`);
  return found.id;
};
export const label = (world: World, name: string) => {
  const found = world.labels.find((l) => l.name === name);
  if (!found) throw new Error(`no label ${name}`);
  return found.id;
};

export function block(world: World, blocker: number, blocked: number, createdAt?: string): void {
  const at = createdAt ?? "2026-01-06T09:00:00.000Z";
  world.relations.push({
    id: uid(9, world.relations.length + 100),
    type: "blocks",
    issueId: issue(world, blocker).id,
    relatedIssueId: issue(world, blocked).id,
    createdAt: at,
    updatedAt: at,
  });
}

export function comment(world: World, number: number, body: string, createdAt: string): void {
  world.comments.push({
    id: uid(10, world.comments.length + 1),
    body,
    issueId: issue(world, number).id,
    parentId: null,
    userId: uid(2, 3),
    createdAt,
    updatedAt: createdAt,
  });
}

/** A second team, OTHER, with one state, a started project before Harbor and one issue. */
export function otherTeam(world: World): Issue {
  const teamId = uid(1, 2);
  world.teams.push({ id: teamId, key: "OTHER", name: "Other" });
  const stateId = uid(3, 50);
  world.states.push({ id: stateId, teamId, name: "Todo", type: "unstarted", position: 1 });
  const projectId = uid(6, 50);
  const [harbor] = world.projects;
  world.projects.push({
    ...(harbor as World["projects"][number]),
    id: projectId,
    name: "Elsewhere",
    teamIds: [teamId],
    sortOrder: 1,
  });
  return add(world, 900, { teamId, stateId, projectId, projectMilestoneId: null });
}

/** The next answers to `operation` pass through `change` on their way back. */
export function alter(operation: string, change: (data: never) => void): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const response = await real(url, init);
    if (JSON.parse(String(init?.body)).operationName !== operation) return response;
    const answer = (await response.json()) as { data: never };
    change(answer.data);
    return Response.json(answer);
  });
}

export const read = (...parts: string[]) => readFileSync(join(...parts), "utf8");
