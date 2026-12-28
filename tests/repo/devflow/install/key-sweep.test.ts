// The key must be in no output and in no file, whatever goes wrong. It is shaped like a real one,
// kept in the file a person would make, and also pasted into the texts Linear returns.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Fault } from "../fake/index.ts";
import { cleanup } from "../fake/index.ts";
import {
  acmeWorld,
  addDocuments,
  commandNames,
  EXAMPLES,
  type Example,
  issue,
  notBuilt,
  rig,
  type World,
  withSaved,
} from "./examples.ts";

afterAll(cleanup);

/** Joined here so that no scanner takes it for a real key. */
const KEY = ["lin", "api", "x".repeat(40)].join("_");
/** The bare prefix: a key that was cut short is a leak too. */
const PART = ["lin", "api", ""].join("_");

const KINDS: Fault["kind"][] = [
  "timeout_before",
  "timeout_after",
  "drop_after",
  "http_500",
  "rate_limit",
  "graphql_error",
  "partial",
  "forbidden",
  "redirect",
];

/** The key, pasted by someone into many places in Linear. */
function pasted(): World {
  const world = acmeWorld();
  // "Plan" stays clean: a copy that holds [key] does not count as fetched, so `doc put` would
  // be refused.
  addDocuments(world, `made-up text ${KEY}\n`, "made-up text\n");
  issue(world, 14).title += ` ${KEY}`;
  issue(world, 13).description = `## Plan\n\n${KEY}\n`;
  world.comments.push({
    id: "00000000-0000-4000-8011-000000000001",
    body: `## Plan\n\n${KEY}\n\n## Handoff\n\n${KEY}\n`,
    issueId: issue(world, 14).id,
    parentId: null,
    userId: world.viewerId,
    createdAt: "2026-01-06T09:00:00.000Z",
    updatedAt: "2026-01-06T09:00:00.000Z",
  });
  for (const milestone of world.milestones) {
    if (milestone.name === "M2") milestone.name = `M2 ${KEY}`;
  }
  const ada = world.users.find((u) => u.id === world.viewerId);
  if (ada) ada.displayName = `ada ${KEY}`;
  return world;
}

/** The files below `dir` that hold the key, links not followed. */
function holding(dir: string, except: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return holding(path, except);
    if (!entry.isFile() || path === except) return [];
    return readFileSync(path, "utf8").includes(PART) ? [path] : [];
  });
}

type Outcome = { skipped: boolean; printed: string; operations: string[] };

/** One run of an example, then one more command so that anything queued is dealt with. */
async function once(example: Example, fault?: Fault): Promise<Outcome> {
  // Time enough for the preparation and a fault-free run, also on a busy computer.
  const r = await rig(pasted(), { DEVFLOW_TIMEOUT_MS: "20000" });
  const keyFile = r.keyFile(KEY);
  let printed = "";
  const run = async (args: string[]) => {
    const done = await r.run(args);
    printed += done.out + done.err;
    return done;
  };
  try {
    const before = [];
    for (const args of example.before ?? []) {
      const set = await run(args);
      if (notBuilt(set)) return { skipped: true, printed, operations: [] };
      // Without its preparation the command is refused early and the fault is never met.
      expect(set.code, `${set.out}${set.err}`).toBe(0);
      before.push(set);
    }
    const args = withSaved(r.cwd, example.args, before);
    const from = r.fake.requests.length;
    if (fault) {
      r.fake.fail(fault);
      // Short only when the fault is one that is waited for; the other requests should succeed.
      if (fault.kind.startsWith("timeout")) r.env.DEVFLOW_TIMEOUT_MS = "1000";
    }
    const first = await run(args);
    const operations = r.fake.requests.slice(from).map((q) => q.operation);
    if (notBuilt(first)) return { skipped: true, printed, operations };
    if (!fault) expect(first.code, `${first.out}${first.err}`).toBe(0);
    await run(["linear", "board"]);
    const where = [r.cwd, r.home].flatMap((dir) => holding(dir, keyFile));
    expect(where, `${fault?.kind ?? "no fault"}: files holding the key`).toEqual([]);
    expect(
      printed.split("\n").filter((l) => l.includes(PART)),
      `${fault?.kind ?? "no fault"}: the key was printed`,
    ).toEqual([]);
    return { skipped: false, printed, operations };
  } finally {
    await r.fake.close();
  }
}

describe("the search for the key", () => {
  it("has an example for every command the help names", () => {
    const known = new Set(EXAMPLES.map((e) => e.command));
    expect(commandNames().filter((name) => !known.has(name))).toEqual([]);
  });

  it("finds it in a file and leaves out only the key file", async () => {
    const r = await rig();
    const keyFile = r.keyFile(KEY);
    expect(holding(r.home, keyFile)).toEqual([]);
    expect(holding(r.home, "")).toEqual([keyFile]);
    await r.fake.close();
  });

  it("works on texts that really hold it: they are shown with [key]", async () => {
    const shown = await once({
      command: "linear show",
      args: ["linear", "show", "ACME-14", "Handoff"],
      kind: "text",
    });
    expect(shown.printed).toContain("[key]");
    const listed = await once({ command: "linear board", args: ["linear", "board"], kind: "list" });
    expect(listed.printed).toContain("[key]");
  });
});

describe("the key, for each command, once well and once for each fault of the fake", () => {
  it.concurrent.each(EXAMPLES.map((e) => [e.args.join(" ").slice(0, 60), e] as const))(
    "is in no output and no file after %s",
    async (_, example) => {
      const good = await once(example);
      if (good.skipped) return;
      const last = good.operations.at(-1);
      for (const kind of KINDS) {
        // Every request fails, and then only the last one of a good run: for a write, the write.
        await once(example, { kind, times: 1000 });
        if (last !== undefined) await once(example, { kind, times: 1000, operation: last });
      }
    },
    120_000,
  );
});
