import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, KEY, put, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 120_000 });
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup();
});

const A = "20260101-first";
const B = "20260102-second";
const lines = (text: string) => text.split("\n").slice(0, -1);
const board = (rows: [string, string][]) =>
  [
    "| Task | Title | Group | Status | Rounds | Branch |",
    "|---|---|---|---|---|---|",
    ...rows.map(([task, status]) => `| ${task} | x | G1 | ${status} | 0 | - |`),
  ].join("\n");

async function two() {
  const s = await sandbox({ origin: false });
  s.writeRequest(
    A,
    { kind: "bug-fix", size: "medium", pr: "https://example.com/pull/7" },
    {
      issue: "ACME-14\n",
      "board.md": board([
        ["T1", "merged"],
        ["T2", "dev"],
        ["T3", "todo"],
        ["T4", "blocked"],
        ["T5", "merged"],
        ["T6", "review"],
        ["T7", "failed"],
      ]),
      "needs-user.md": "- [ ] **Sign in.**\n- [x] done\n",
    },
  );
  s.writeRequest(B, { status: "done" }, { "needs-user.md": "- [ ] later\n" });
  put(s.cwd, {
    ".build/backlog.md": `${["1", "2", "3", "4", "5", "6"].map((n) => `- idea ${n}`).join("\n")}\n\n`,
  });
  return s;
}

describe("status", () => {
  it("shows each open request, the newest backlog lines and the totals", async () => {
    const s = await two();
    const run = await s.run(["status"]);
    expect(run).toMatchObject({ code: 0, err: "" });
    expect(lines(run.out)).toEqual([
      `${A}: status running, kind bug-fix, size medium, issue ACME-14, pr https://example.com/pull/7`,
      "  tasks: 1 todo, 1 dev (T2), 1 review (T6), 2 merged, 1 failed (T7), 1 blocked (T4)",
      "  needs you: **Sign in.**",
      "backlog: 6 lines, newest last:",
      "  - idea 2",
      "  - idea 3",
      "  - idea 4",
      "  - idea 5",
      "  - idea 6",
      "OK status 1 open requests, 1 things wait for the person",
    ]);
  });

  it("shows the named request, open or not, without the backlog", async () => {
    const s = await two();
    expect(lines((await s.run(["status", B])).out)).toEqual([
      `${B}: status done, kind feat, size small`,
      "  tasks: none",
      "  needs you: later",
      "OK status 0 open requests, 1 things wait for the person",
    ]);
  });

  it("shows at most 10 things per request and counts all", async () => {
    const s = await sandbox({ origin: false });
    const items = Array.from({ length: 13 }, (_, i) => `- [ ] item ${i}`).join("\n");
    s.writeRequest(A, {}, { "needs-user.md": items });
    const all = lines((await s.run(["status"])).out);
    expect(all.filter((l) => l.startsWith("  needs you:"))).toHaveLength(10);
    expect(all).toContain("  ... and 3 more");
    expect(all.at(-1)).toBe("OK status 1 open requests, 13 things wait for the person");
  });

  it("counts a missing board.md, needs-user.md and backlog as empty", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(A);
    expect(lines((await s.run(["status"])).out)).toEqual([
      `${A}: status running, kind feat, size small`,
      "  tasks: none",
      "backlog: 0 lines",
      "OK status 1 open requests, 0 things wait for the person",
    ]);
  });

  it("puts text from files through clean: one line each, at most 160 characters", async () => {
    const s = await sandbox({ origin: false });
    const shaped = ["lin", "api", "y".repeat(30)].join("_");
    s.writeRequest(
      A,
      { kind: "feat\u001b[31m" },
      { "needs-user.md": `- [ ] \u001b]0;title\u0007a\u202eb ${shaped} ${"z".repeat(300)}` },
    );
    put(s.cwd, { ".build/backlog.md": `OK status 9 open requests\u0000, ${"w".repeat(300)}\n` });
    const run = await s.run(["status"]);
    for (const line of lines(run.out)) expect(Array.from(line).length).toBeLessThanOrEqual(160);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that none is left is the point
    expect(run.out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u202e]/);
    expect(run.out).toContain("needs you:  ab [key] zzz");
    expect(run.out).toMatch(/^ {2}OK status 9 open requests , www/m);
  });

  it("reads no key, opens no connection and starts no program, with Linear set up", async () => {
    const s = await sandbox({ linear: true });
    s.writeRequest(A, {}, { issue: "ACME-14\n" });
    put(s.home, { ".config/devflow/linear.key": `${KEY}\n` });
    chmodSync(join(s.home, ".config/devflow/linear.key"), 0o644);
    const bin = join(s.home, "watch");
    const marker = join(s.home, "started");
    for (const name of ["git", "gh", "bash"]) {
      put(bin, { [name]: `#!/bin/sh\necho ${name} >> '${marker}'\nexit 1\n` });
      chmodSync(join(bin, name), 0o755);
    }
    const env = { PATH: bin, DEVFLOW_LINEAR_KEY: "" };
    const fetched = vi.spyOn(globalThis, "fetch");

    const run = await s.run(["status"], { env });
    expect(run).toMatchObject({ code: 0, err: "" });
    expect(run.out).toContain("issue ACME-14");
    expect(existsSync(marker)).toBe(false);
    expect(fetched).not.toHaveBeenCalled();
    expect(s.fake?.requests).toEqual([]);
    expect(existsSync(join(s.home, ".local/state"))).toBe(false);

    // The same setting does notice a key that is read and a program that is started.
    expect((await s.run(["linear", "board"], { env })).out).toMatch(/^REFUSED others/);
    await s.run(["look"], { env });
    expect(existsSync(marker)).toBe(true);
  });

  it.each([
    ["without", false],
    ["with", true],
  ])("opens no key file when it refuses %s Linear set up", async (_, withLinear) => {
    const s = await sandbox({ origin: false, linear: withLinear });
    // The word of a key file that was opened would be hidden in the answer.
    put(s.home, { ".config/devflow/linear.key": "checkout\n" });
    const run = await s.run(["status", A], { env: { DEVFLOW_LINEAR_KEY: "" } });
    expect(run).toMatchObject({ code: 1, out: `REFUSED no request ${A} in this checkout\n` });
  });

  it.each([
    [["status", "a", "b"], 2],
    [["status", "demo"], 2],
    [["status", A], 1],
  ])("answers %j with exit %i", async (args, code) => {
    const s = await sandbox({ origin: false });
    expect((await s.run(args)).code).toBe(code);
  });

  it("passes on a backlog that cannot be read, instead of counting it as empty", async () => {
    const s = await sandbox({ origin: false });
    mkdirSync(join(s.cwd, ".build/backlog.md"), { recursive: true });
    const run = await s.run(["status"]);
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/^FAILED unexpected: EISDIR/);
  });
});
