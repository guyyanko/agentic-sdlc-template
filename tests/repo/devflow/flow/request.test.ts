import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Ctx, createContext } from "../../../../scripts/devflow/core/context.ts";
import { Failure, Refusal, UsageError } from "../../../../scripts/devflow/core/output.ts";
import {
  boardRows,
  checkoutProblems,
  isOpen,
  openItems,
  readRequest,
  readRequests,
} from "../../../../scripts/devflow/flow/request.ts";
import { cleanup, put, type Sandbox, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 120_000 });
afterEach(cleanup);

function ctxFor(s: Sandbox): Ctx {
  const io = { cwd: s.cwd, env: { ...s.env, HOME: s.home }, out() {}, err() {} };
  return createContext(io, "optional", () => {});
}

const A = "20260101-first";
const B = "20260102-second";

describe("readRequests and readRequest", () => {
  it("reads meta and the issue file, by id, and skips what is no request", async () => {
    const s = await sandbox({ origin: false });
    expect(readRequests(ctxFor(s))).toEqual([]);
    s.writeRequest(B, { kind: "bug-fix", size: "large", pr: "https://example.com/pull/7?a=b" });
    s.writeRequest(A, {}, { issue: "ACME-14\nsecond line\n" });
    mkdirSync(s.request("20260103-no-meta"));
    put(s.request("not-an-id"), { meta: "status=running\n" });

    expect(readRequests(ctxFor(s))).toEqual([
      {
        id: A,
        dir: s.request(A),
        kind: "feat",
        size: "small",
        status: "running",
        branch: `build/${A}`,
        pr: "",
        issue: "ACME-14",
      },
      expect.objectContaining({
        id: B,
        kind: "bug-fix",
        size: "large",
        pr: "https://example.com/pull/7?a=b",
        issue: null,
      }),
    ]);
    expect(readRequest(ctxFor(s), B).id).toBe(B);
  });

  it.each([undefined, "", "demo", "../20260101-first", "20260101-first/..", "20260101-First"])(
    "takes %j for a usage error, before it is part of a path",
    async (id) => {
      const s = await sandbox({ origin: false });
      expect(() => readRequest(ctxFor(s), id)).toThrow(UsageError);
    },
  );

  it("refuses an id that is not here", async () => {
    const s = await sandbox({ origin: false });
    expect(() => readRequest(ctxFor(s), A)).toThrow(
      new Refusal(`no request ${A} in this checkout`),
    );
  });

  it("passes on an error that is not a missing file", async () => {
    const s = await sandbox({ origin: false });
    mkdirSync(join(s.request(A), "meta"), { recursive: true });
    expect(() => readRequests(ctxFor(s))).toThrow(/EISDIR/);
  });

  it.each([
    ["done", false],
    ["cancelled", false],
    ["handed_over", false],
    ["triage", true],
    ["running", true],
    ["pr_open", true],
  ])("takes a request with status %s as open: %s", async (status, open) => {
    const s = await sandbox({ origin: false });
    s.writeRequest(A, { status });
    expect(isOpen(readRequest(ctxFor(s), A))).toBe(open);
  });
});

describe("boardRows and openItems", () => {
  it("reads the task table only", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(
      A,
      {},
      {
        "board.md": [
          "# Board",
          "",
          "| Task | Title | Group | Status | Rounds | Branch |",
          "|---|---|---|---|---|---|",
          "| T1 | a \\| b | G1 | merged | 1 | task-a |",
          "| T2 | c | G1 | dev | 0 | - |",
          "",
          "## Work packages",
          "| WP | Title | Milestone | Blocked by | Status |",
          "|---|---|---|---|---|",
          "| WP-101 | d | M1 | - | todo |",
        ].join("\n"),
      },
    );
    expect(boardRows(readRequest(ctxFor(s), A))).toEqual([
      { task: "T1", title: "a \\| b", status: "merged", branch: "task-a" },
      { task: "T2", title: "c", status: "dev", branch: "-" },
    ]);
  });

  it("reads each unticked item and no ticked one", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(
      A,
      {},
      {
        "needs-user.md": "## x\r\n- [ ] one\r\n- [x] done\r\n  - [ ] two\r\n- three\r\n",
      },
    );
    expect(openItems(readRequest(ctxFor(s), A))).toEqual(["one", "two"]);
  });

  it("counts a missing board.md and needs-user.md as empty", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(A);
    const r = readRequest(ctxFor(s), A);
    expect([boardRows(r), openItems(r)]).toEqual([[], []]);
  });
});

describe("checkoutProblems", () => {
  const open = (id: string) =>
    `${id} is open in this checkout; resume it, or use its own session: claude --worktree <name>`;

  it("finds nothing in a clean checkout on main, with an open request elsewhere", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(A);
    expect(await checkoutProblems(ctxFor(s))).toEqual([]);
  });

  it("names uncommitted work and the open request whose branch is checked out", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(A);
    await s.git("switch", "-q", "-c", `build/${A}`);
    put(s.cwd, { "new.txt": "x\n" });
    expect(await checkoutProblems(ctxFor(s))).toEqual(["there is uncommitted work", open(A)]);
  });

  it("does not name a closed request whose branch is checked out", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(A, { status: "done" });
    await s.git("switch", "-q", "-c", `build/${A}`);
    expect(await checkoutProblems(ctxFor(s))).toEqual([]);
  });

  it("finds nothing wrong with a detached checkout", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(A);
    await s.git("switch", "-q", "--detach");
    expect(await checkoutProblems(ctxFor(s))).toEqual([]);
  });

  it("fails when git cannot say, instead of calling the checkout clean", async () => {
    const s = await sandbox({ origin: false });
    rmSync(join(s.cwd, ".git/HEAD"));
    const error = await checkoutProblems(ctxFor(s)).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Failure);
    expect((error as Error).message).toMatch(/^git status failed: .*not a git repository/);
  });
});
