// A key that a line end, a tab or a markdown backslash broke in two is found like a whole one:
// through the commands that read, post, check and fill. The key here is made up.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, DEMO, put, readyRequest, type Sandbox, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 180_000 });
afterEach(cleanup);

const ROOT = join(import.meta.dirname, "../../../..");
/** Shaped like a key and joined here, so that no scanner takes it for one. */
const SHAPED = ["lin", "api", "Zq9X".repeat(10)].join("_");
/** Any piece of its body. */
const PIECE = /Zq9|q9XZ|9XZq|XZq9/;

const BROKEN: [string, string][] = [
  ["a line end after 12 characters", `${SHAPED.slice(0, 12)}\n${SHAPED.slice(12)}`],
  ["a line end after 24 characters", `${SHAPED.slice(0, 24)}\n${SHAPED.slice(24)}`],
  ["a tab", `${SHAPED.slice(0, 12)}\t${SHAPED.slice(12)}`],
  ["backslashes as markdown writes them", SHAPED.replaceAll("_", "\\_")],
];

const BRIEF = `# T1 · feat(web): add a greeting

## Goal
The page greets.

## Acceptance criteria
- [ ] It greets.

**Touches:** \`apps/web/page.ts\`
**Skills:** none
`;

/** A request with one task and everything `prompt developer` needs. */
async function prompting(key: string): Promise<Sandbox> {
  const s = await sandbox();
  for (const name of [
    ".claude/skills/build/prompts.md",
    "docs/process/safety.md",
    ".claude/agents",
    "docs/process/specialists",
  ]) {
    cpSync(join(ROOT, name), join(s.cwd, name), { recursive: true });
  }
  await s.git("add", "-A");
  await s.git("commit", "-q", "-m", "chore: the kit");
  await s.git("switch", "-q", "-c", `build/${DEMO}`);
  s.writeRequest(
    DEMO,
    {},
    {
      "board.md": `| Task | Title | Group | Status | Rounds | Branch |\n|---|---|---|---|---|---|\n| T1 | a | G1 | todo | 0 | - |\n`,
      "notes.md": `## All\nuse ${key}\n`,
      "tasks/T1.md": BRIEF,
    },
  );
  return s;
}

describe.each(BROKEN)("a key broken by %s", (_, key) => {
  it("is in no line of read", async () => {
    const s = await sandbox({ origin: false });
    s.writeRequest(DEMO, {}, { "plan.md": `## Summary\nfound ${key} here\n` });
    const run = await s.run(["read", `${DEMO}/plan`]);
    expect(run.code, run.out + run.err).toBe(0);
    expect(run.out).toContain("found [key] here");
    expect(run.out + run.err).not.toMatch(PIECE);
  });

  it("makes linear comment refuse, and nothing reaches Linear", async () => {
    const s = await sandbox({ linear: true, origin: false });
    put(s.cwd, { "c.md": `found ${key} here\n` });
    const run = await s.run(["linear", "comment", "ACME-14", "c.md"]);
    expect(run.code, run.out + run.err).toBe(1);
    expect(run.out + run.err).toContain("the text holds a Linear key");
    expect(run.out + run.err).not.toMatch(PIECE);
    expect(s.fake?.requests).toEqual([]);
  });

  it("makes publish --check refuse it in pr.md", async () => {
    const s = await sandbox();
    await readyRequest(s, { "pr.md": `## Summary\nfound ${key}\n\nRequest: ${DEMO}\n` });
    await s.git("switch", "-q", `build/${DEMO}`);
    const run = await s.run(["publish", DEMO, "--check"]);
    expect(run.code, run.out + run.err).toBe(1);
    expect(run.err).toContain("pr.md holds a Linear key or text like one");
    expect(run.out + run.err).not.toMatch(PIECE);
  });

  it("makes prompt refuse it in notes.md", async () => {
    const s = await prompting(key);
    const run = await s.run(["prompt", "developer", DEMO, "T1"]);
    expect(run.code, run.out + run.err).toBe(1);
    expect(run.err).toContain("notes.md holds a key, or text shaped like one");
    expect(run.out + run.err).not.toMatch(PIECE);
  });
});
