import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import { type Ctx, createContext } from "../../../../scripts/devflow/core/context.ts";
import { linear, linearCheck } from "../../../../scripts/devflow/flow/linear.ts";
import { runCli, uid } from "../fake/index.ts";
import { cleanup, KEY, NOW, put, type Sandbox, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 120_000 });
afterEach(cleanup);

const ME = `${uid(2, 1)},${uid(2, 2)}`;
const CLAIM = ["claim", "ACME-14", "--kind", "feat", "--size", "small", "--area", "web"];

function envFor(s: Sandbox, more: Record<string, string> = {}): Record<string, string> {
  return { HOME: s.home, DEVFLOW_ME: ME, DEVFLOW_LINEAR_KEY: KEY, ...more };
}

function ctxFor(s: Sandbox, env = envFor(s)): Ctx & { notes: string[]; printed: string[] } {
  const notes: string[] = [];
  const printed: string[] = [];
  const io = {
    cwd: s.cwd,
    env: { ...env, DEVFLOW_LINEAR_URL: s.fake?.url ?? "" },
    out: (l: string) => printed.push(l),
    err: (l: string) => notes.push(l),
    now: () => NOW,
  };
  return Object.assign(
    createContext(io, "optional", () => {}),
    { notes, printed },
  );
}

/** A comment asked for while nothing listens at Linear's address, so that it waits. */
async function waiting(s: Sandbox, text: string): Promise<void> {
  put(s.cwd, { "c.md": `${text}\n` });
  // Once with Linear there, so that the names a write needs are remembered.
  expect((await s.run(["linear", "set", "ACME-16", "+task"])).code).toBe(0);
  const run = await runCli(main, ["linear", "comment", "ACME-14", "c.md"], {
    cwd: s.cwd,
    home: s.home,
    env: envFor(s),
  });
  expect(run.out).toMatch(/^OK ACME-14 queued/);
  if (s.fake) s.fake.requests.length = 0;
}

const sent = (s: Sandbox) =>
  s.fake?.requests.filter((r) => r.operation === "WriteCommentCreate").length;

describe("a Linear command run from a lifecycle command", () => {
  it("gives the OK line with code 0 and prints nothing on stdout", async () => {
    const s = await sandbox({ linear: true });
    const ctx = ctxFor(s);
    const answer = await linear(ctx, CLAIM);
    expect(answer).toEqual({ code: 0, line: expect.stringMatching(/^OK ACME-14 claimed: /) });
    expect(ctx.printed).toEqual([]);
  });

  it("gives a refusal as code 1 and its line", async () => {
    const s = await sandbox({ linear: true });
    const issue = s.world.issues.find((i) => i.number === 14);
    Object.assign(issue as object, { assigneeId: uid(2, 3) });
    const answer = await linear(ctxFor(s), CLAIM);
    expect(answer).toEqual({
      code: 1,
      line: expect.stringMatching(/^REFUSED ACME-14 is assigned/),
    });
  });

  it("gives a failure as code 1 and its line", async () => {
    const s = await sandbox({ linear: true });
    s.fake?.fail({ kind: "forbidden", times: 100 });
    const answer = await linear(ctxFor(s), CLAIM);
    expect(answer).toEqual({ code: 1, line: expect.stringMatching(/^FAILED /) });
  });

  it("gives a usage error as code 2 with its message, and throws nothing", async () => {
    const s = await sandbox({ linear: true });
    expect(await linear(ctxFor(s), ["claim", "ACME-14"])).toEqual({
      code: 2,
      line: "claim needs --kind and --area",
    });
    expect(await linear(ctxFor(s), ["merge"])).toEqual({
      code: 2,
      line: 'no Linear command "merge"',
    });
  });

  it("answers, without throwing, in a project with no settings file", async () => {
    const s = await sandbox();
    expect(await linear(ctxFor(s), CLAIM)).toEqual({
      code: 1,
      line: "FAILED this command has no project settings",
    });
  });

  it("sends a waiting comment first, once per run", async () => {
    const s = await sandbox({ linear: true });
    await waiting(s, "first");
    const ctx = ctxFor(s);
    await linear(ctx, ["set", "ACME-14", "+web"]);
    const operations = s.fake?.requests.map((r) => r.operation) ?? [];
    expect(sent(s)).toBe(1);
    expect(operations.indexOf("WriteCommentCreate")).toBeLessThan(
      operations.indexOf("WriteIssueUpdate"),
    );
    expect(ctx.notes).toContain("sent 1 waiting change");

    await waiting(s, "second");
    await linear(ctx, ["set", "ACME-14", "+db"]);
    expect(sent(s)).toBe(0);
    // The next run sends it.
    await linear(ctxFor(s), ["set", "ACME-14", "-db"]);
    expect(sent(s)).toBe(1);
  });

  it("never gives the key of the key file in its line or its notes", async () => {
    const s = await sandbox({ linear: true });
    mkdirSync(join(s.home, ".config/devflow"), { recursive: true });
    writeFileSync(join(s.home, ".config/devflow/linear.key"), `${KEY}\n`, { mode: 0o600 });
    const grace = s.world.users.find((u) => u.id === uid(2, 3));
    Object.assign(grace as object, { displayName: `grace ${KEY}` });
    const issue = s.world.issues.find((i) => i.number === 14);
    Object.assign(issue as object, { assigneeId: uid(2, 3) });
    const ctx = ctxFor(s, envFor(s, { DEVFLOW_LINEAR_KEY: "" }));
    const answer = await linear(ctx, CLAIM);
    expect(answer.line).toContain("grace [key]");
    expect([answer.line, ...ctx.notes].join("\n")).not.toContain(KEY);
  });

  it("gives the line that check answers", async () => {
    const s = await sandbox({ linear: true });
    expect(await linearCheck(ctxFor(s))).toEqual({
      code: 0,
      line: expect.stringMatching(/^OK check workspace acme, you are ada /),
    });
  });
});
