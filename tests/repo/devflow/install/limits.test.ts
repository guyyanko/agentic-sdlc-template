// The size of every answer, measured on a world large enough to overflow each of them.
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { HELP, LINEAR_HELP } from "../../../../scripts/devflow/cli.ts";
import { cleanup } from "../fake/index.ts";
import {
  acmeWorld,
  addDocuments,
  BIG,
  commandNames,
  EXAMPLES,
  type Example,
  issue,
  notBuilt,
  rig,
  STUBS,
  uid,
  type World,
  withSaved,
} from "./examples.ts";

afterAll(cleanup);

const LIMITS = { listItems: 30, outputLines: 80, outputChars: 4000 };
const LINE = 200;
const LONG = " and a very long made-up title".repeat(20);

function largeWorld(): World {
  const world = acmeWorld();
  const [template] = world.issues.filter((i) => i.number === 14);
  if (!template) throw new Error("no ACME-14");
  for (const one of world.issues) one.title += LONG;
  const label = (name: string) => world.labels.find((l) => l.name === name)?.id as string;
  for (let n = 100; world.issues.length < 300; n++) {
    const group = n % 4;
    world.issues.push({
      ...template,
      id: uid(8, n),
      number: n,
      title: `Made-up work ${n}${LONG}`,
      sortOrder: 1000 + n,
      // Mine, someone else's ahead of the pick, in progress, and waiting for an answer.
      assigneeId: group === 0 ? uid(2, 1) : group === 1 ? uid(2, 3) : null,
      stateId: group === 2 ? uid(3, 3) : uid(3, 2),
      labelIds: group === 3 ? [label("needs-you")] : [label("work-package")],
      ...(group === 1 && n < 260 ? { sortOrder: 101 + (n % 30) } : {}),
    });
  }
  issue(world, 14).description = BIG;
  issue(world, 13).description = BIG;
  for (let n = 0; n < 40; n++) {
    world.comments.push({
      id: uid(11, n),
      body: `## Note ${n} ${"with a long heading ".repeat(5)}\n\ntext\n`,
      issueId: uid(8, 14),
      parentId: null,
      userId: uid(2, 1),
      createdAt: "2026-01-06T09:00:00.000Z",
      updatedAt: "2026-01-06T09:00:00.000Z",
    });
  }
  for (let n = 0; n < 40; n++) {
    world.milestones.push({
      id: uid(7, 10 + n),
      projectId: uid(6, 1),
      name: `Later ${n}${LONG}`,
      description: null,
      sortOrder: 100 + n,
      targetDate: null,
      createdAt: "2026-01-06T09:00:00.000Z",
      updatedAt: "2026-01-06T09:00:00.000Z",
      archivedAt: null,
    });
  }
  addDocuments(world, BIG);
  return world;
}

/** What is wrong with the size of one answer. */
function problems(kind: Example["kind"], out: string): string[] {
  const lines = out.replace(/\n$/, "").split("\n");
  const found = lines
    .filter((l) => Array.from(l).length > LINE)
    .map(() => "a line over 200 characters");
  if (kind === "write" && lines.length !== 1) found.push(`${lines.length} lines, not one`);
  // `next` has two lines before its list.
  if (kind === "list" && lines.length > LIMITS.listItems + 3) found.push(`${lines.length} lines`);
  if (kind === "text") {
    if (lines.length > LIMITS.outputLines) found.push(`${lines.length} lines`);
    if (Array.from(out).length > LIMITS.outputChars) found.push(`${out.length} characters`);
  }
  return found;
}

/** The arguments that must end in a file: the text they are about is far too long to print. */
const TO_A_FILE = ["linear show ACME-14 Plan", "linear show ACME-13 body"];
/** The lists that must say how much they left out. */
const OVERFLOWS = [
  "linear board",
  "linear board mine",
  "linear board inflight",
  "linear board needs",
  "linear next",
  "linear find work",
  "linear project milestones Harbor",
];

describe("the measure itself", () => {
  it("fires on an answer that is too long in each way", () => {
    expect(problems("write", `OK ${"x".repeat(200)}\n`)).toEqual(["a line over 200 characters"]);
    expect(problems("write", "OK a\nOK b\n")).toEqual(["2 lines, not one"]);
    expect(problems("list", "a\n".repeat(34))).toEqual(["34 lines"]);
    expect(problems("text", "a\n".repeat(81))).toEqual(["81 lines"]);
    expect(problems("text", `${"x".repeat(150)}\n`.repeat(30))).toEqual(["4530 characters"]);
  });

  it("reads the names from the help and finds an example for each", () => {
    expect(commandNames()).toHaveLength(19);
    const known = new Set(EXAMPLES.map((e) => e.command));
    expect(commandNames().filter((name) => !known.has(name))).toEqual([]);
    const more = `${LINEAR_HELP}\n  release NAME`;
    expect(commandNames(HELP, more).filter((name) => !known.has(name))).toEqual(["linear release"]);
  });
});

describe("the skip of a stub", () => {
  it("fires only on exactly the answer of a stub", () => {
    expect(notBuilt({ out: "FAILED not built yet\n" })).toBe(true);
    for (const out of [
      "FAILED not built yet: the rest\n",
      "a line\nFAILED not built yet\n",
      "REFUSED not built yet\n",
      "OK done\n",
      "",
    ]) {
      expect(notBuilt({ out }), out).toBe(false);
    }
  });
});

describe("help", () => {
  it.each(commandNames())("of %s fits 100 characters a line", async (name) => {
    const r = await rig();
    const run = await r.run([...name.split(" "), "--help"]);
    await r.fake.close();
    expect(run.code).toBe(0);
    for (const line of run.out.split("\n")) expect(line.length).toBeLessThanOrEqual(100);
  });

  it("stays within 15 and 30 lines", () => {
    expect(HELP.split("\n").length).toBeLessThanOrEqual(15);
    expect(LINEAR_HELP.split("\n").length).toBeLessThanOrEqual(30);
  });
});

describe("every command on a large world", () => {
  it.each(EXAMPLES.map((e) => [e.args.join(" ").slice(0, 60), e] as const))(
    "%s stays within its limits",
    async (_, example) => {
      const r = await rig(largeWorld(), { DEVFLOW_LINEAR_KEY: "test-key-not-real" });
      try {
        const before = [];
        for (const args of example.before ?? []) {
          const set = await r.run(args);
          if (notBuilt(set)) {
            expect(STUBS, "only these may be left out").toContain(example.command);
            return;
          }
          expect(set.code, set.out).toBe(0);
          before.push(set);
        }
        const run = await r.run(withSaved(r.cwd, example.args, before));
        if (notBuilt(run)) {
          expect(STUBS, "only these may be left out").toContain(example.command);
          return;
        }
        // An example that fails measures nothing. setup --check answers 0 here: nothing is missing.
        expect(run.code, `${run.out}${run.err}`).toBe(0);
        expect(problems(example.kind, run.out)).toEqual([]);
        const name = example.args.join(" ");
        if (OVERFLOWS.includes(name)) expect(run.out).toMatch(/^… and [0-9]+ more$/m);
        if (TO_A_FILE.includes(name)) {
          const path = /^full text: (.+)$/m.exec(run.out)?.[1] as string;
          expect(readFileSync(path, "utf8").length).toBeGreaterThan(LIMITS.outputChars);
        }
      } finally {
        await r.fake.close();
      }
    },
    30_000,
  );
});
