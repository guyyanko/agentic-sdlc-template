// What `devflow prompt` saves the coordinator: it types a command and one line in place of the
// whole prompt. Measured on the seven roles; the table is printed. Characters, not tokens.
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { cleanup, DEMO, type Sandbox, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 180_000 });
afterAll(cleanup);

const CASES: [role: string, name: string, subject: string[]][] = [
  ["product-manager", "spec", []],
  ["ux-designer", "design", []],
  ["lead-planner", "plan", []],
  ["developer", "developer", ["T1"]],
  ["reviewer", "reviewer", ["T1"]],
  ["gate-checker", "verify", []],
  ["product-walker", "walk", []],
];

const ROOT = join(import.meta.dirname, "../../../..");

/** A made-up request with what the seven prompts need, and the real prompts and safety rules. */
async function project(): Promise<Sandbox> {
  const s = await sandbox();
  for (const name of [".claude/skills/build/prompts.md", ".claude/agents", "docs/process"]) {
    cpSync(join(ROOT, name), join(s.cwd, name), { recursive: true });
  }
  await s.git("switch", "-q", "-c", `build/${DEMO}`);
  await s.git("branch", "task-a");
  s.writeRequest(
    DEMO,
    { status: "running" },
    {
      "request.md": "Greet the visitor.\n",
      "spec.md": "A spec.\n",
      "plan.md": "## Summary\nA plan.\n",
      "notes.md": "## All\nnone\n",
      "board.md": `| Task | Title | Status | Branch |\n|---|---|---|---|\n| T1 | greet | todo | task-a |\n`,
      "tasks/T1.md":
        "## Goal\nGreet.\n\n## Acceptance criteria\n- [ ] It greets.\n\n**Touches:** `apps/web/page.ts`\n",
      "reports/T1.md": "## Summary\nDone.\n",
    },
  );
  return s;
}

/** The sizes of one delegation: what is typed, and the prompt the agent reads. */
async function measure(p: Sandbox, name: string, subject: string[]) {
  const args = ["prompt", name, DEMO, ...subject];
  const run = await p.run(args);
  expect(run.code, `${run.out}${run.err}`).toBe(0);
  const line = /^text: (.*)$/m.exec(run.out)?.[1] as string;
  const path = /^Read (.*) and do exactly what it says\.$/.exec(line)?.[1] as string;
  // As protocol.md section 9 runs it. notes.md, typed once for a request, is not counted.
  return {
    typed: `bash scripts/devflow/devflow.sh ${args.join(" ")}`.length + line.length,
    prompt: readFileSync(path, "utf8").length,
  };
}

describe("what the coordinator types", () => {
  it("is at most a fifth of the prompt, for one prompt of each of the seven roles", async () => {
    const p = await project();
    const rows = ["| Role | Prompt | Typed | Prompt file | Share |", "|---|---|---|---|---|"];
    for (const [role, name, subject] of CASES) {
      const { typed, prompt } = await measure(p, name, subject);
      const share = Math.round((typed / prompt) * 100);
      rows.push(`| ${role} | ${name} | ${typed} | ${prompt} | ${share}% |`);
      expect(typed * 5, `${name}: ${typed} of ${prompt}`).toBeLessThanOrEqual(prompt);
    }
    process.stdout.write(`${rows.join("\n")}\n`);
  });
});
