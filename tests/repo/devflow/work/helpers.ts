// The write rig with what claim, doc and project need on top.
import { afterEach, beforeEach, vi } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import type { Rejected } from "../../../../scripts/devflow/linear/queue.ts";
import { cleanup, runCli, type World } from "../fake/index.ts";
import { type Rig, rig } from "../write/helpers.ts";

/** A rig for each test, closed and removed after it. */
export function withRig(): () => Rig {
  let t: Rig;
  beforeEach(async () => {
    t = await rig();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.fake.close();
    cleanup();
  });
  return () => t;
}

/** A command that answers with more than one line. */
export async function list(t: Rig, ...args: string[]) {
  const r = await runCli(main, ["linear", ...args], {
    fake: t.fake,
    cwd: t.cwd,
    home: t.home,
    env: t.env,
  });
  return { ...r, lines: r.out.split("\n").slice(0, -1) };
}

export const asked = (t: Rig, operation: string) =>
  t.fake.requests.filter((r) => r.operation === operation);
export const rejected = (t: Rig) => t.state<Rejected[]>("rejected");
export const queue = (t: Rig) => t.state<unknown[]>("queue");

export const labelId = (world: World, name: string) =>
  world.labels.find((l) => l.name === name)?.id as string;
export const labelNames = (world: World, ids: string[]) =>
  ids.map((id) => world.labels.find((l) => l.id === id)?.name).sort();

/**
 * Answers one operation in the test's own words, without the fake seeing it: what the fake's
 * faults cannot do. Every other request goes through.
 */
export function intercept(operation: string, answer: () => Response): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { operationName } = JSON.parse(String(init?.body)) as { operationName: string };
    return operationName === operation ? answer() : real(input, init);
  });
}

/** What `fetch` throws when nothing listens. */
export function refusedConnection(): Response {
  throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
}
