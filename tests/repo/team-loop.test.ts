import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// build-loop.sh works in the checkout it lives in (`cd "$(dirname "$0")/.."`), so each test copies it, with the
// request.sh its cycles call, into a throwaway git checkout. A stub claude stands in for the real one.
const here = join(import.meta.dirname, "..", "..");
const ID = "20260105-demo";
const PR = "https://github.com/example/market/pull/9";

let tmp = "";
let prompts = "";

function setup(status: string, size = "medium") {
  mkdirSync(join(tmp, "scripts", "team"), { recursive: true });
  copyFileSync(join(here, "scripts", "build-loop.sh"), join(tmp, "scripts", "build-loop.sh"));
  copyFileSync(
    join(here, "scripts", "team", "request.sh"),
    join(tmp, "scripts", "team", "request.sh"),
  );
  spawnSync("git", ["init", "-q", "-b", "main"], {
    cwd: tmp,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  mkdirSync(join(tmp, ".build", "requests", ID), { recursive: true });
  writeFileSync(
    join(tmp, ".build", "requests", ID, "meta"),
    `id=${ID}\nkind=feat\nsize=${size}\nbranch=build/${ID}\nstatus=${status}\n`,
  );
}

/** Runs the loop. The stub claude records its prompt, then leaves the request in STUB_STATUS (and a PR link). */
function loop(more: Record<string, string> = {}) {
  const r = spawnSync("bash", [join(tmp, "scripts", "build-loop.sh"), ID], {
    cwd: tmp,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: tmp,
      GIT_CONFIG_GLOBAL: "/dev/null",
      TEAM_CLAUDE_BIN: join(tmp, "claude-stub"),
      STUB_PROMPTS: prompts,
      ...more,
    },
    encoding: "utf8",
  });
  const calls = existsSync(prompts)
    ? readFileSync(prompts, "utf8").split("\n=== end\n").filter(Boolean)
    : [];
  return { code: r.status, out: r.stdout, err: r.stderr, calls };
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "team-loop-test-")));
  prompts = join(tmp, "prompts.log");
  writeFileSync(
    join(tmp, "claude-stub"),
    [
      "#!/usr/bin/env bash",
      // The prompt is the last argument.
      'for a in "$@"; do last=$a; done',
      'printf "%s\\n=== end\\n" "$last" >> "$STUB_PROMPTS"',
      `if [ -n "$STUB_STATUS" ]; then bash scripts/team/request.sh mark ${ID} "$STUB_STATUS" >/dev/null; fi`,
      `if [ "$STUB_STATUS" = pr_open ]; then echo "pr=${PR}" >> .build/requests/${ID}/meta; fi`,
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(tmp, "claude-stub"), 0o755);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("scripts/build-loop.sh", () => {
  it("runs a cycle on a rerun after needs_user, instead of stopping at once", () => {
    setup("needs_user");
    const r = loop({ STUB_STATUS: "pr_open" });
    expect(r.calls).toHaveLength(1);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`The pull request is open: ${PR}`);
  });

  it("runs a cycle on a rerun after waiting_go, and stops with exit 2 when the cycle needs the person", () => {
    setup("waiting_go");
    const r = loop({ STUB_STATUS: "needs_user" });
    expect(r.calls).toHaveLength(1);
    expect(r.code).toBe(2);
    expect(r.out).toContain("The request needs you.");
  });

  it("runs a cycle when the PR was open (it may have merged), and prints the link when it still is", () => {
    setup("pr_open");
    const r = loop({ STUB_STATUS: "pr_open" });
    expect(r.calls).toHaveLength(1);
    expect(r.code).toBe(0);
    expect(r.out).toContain(PR);
  });

  it("keeps cycling while the request runs, up to MAX_CYCLES", () => {
    setup("running");
    const r = loop({ STUB_STATUS: "running", MAX_CYCLES: "2" });
    expect(r.calls).toHaveLength(2);
    expect(r.out).toContain("Stopped after 2 cycles.");
  });

  it("runs nothing for a request that is done, cancelled or handed over", () => {
    for (const status of ["done", "cancelled", "handed_over"]) {
      setup(status);
      rmSync(prompts, { force: true });
      const r = loop({ STUB_STATUS: "running" });
      expect(r.code, status).toBe(0);
      expect(r.calls, status).toHaveLength(0);
    }
  });

  it("sends a large request to ORCHESTRATE.md and the others to the /build skill, never to ask a question", () => {
    setup("running", "large");
    const large = loop({ STUB_STATUS: "pr_open" }).calls[0] ?? "";
    expect(large).toMatch(/^Read ORCHESTRATE\.md \(read docs\/process\/ as its section 0 says/);
    expect(large).toContain(`run request ${ID} in loop mode`);
    expect(large).not.toContain("SKILL.md");

    rmSync(prompts, { force: true });
    setup("running", "small");
    const small = loop({ STUB_STATUS: "pr_open" }).calls[0] ?? "";
    expect(small).toMatch(
      /^Read \.claude\/skills\/build\/SKILL\.md \(read docs\/process\/ as its section 2 says/,
    );
    expect(small).not.toContain("ORCHESTRATE.md");
    for (const p of [large, small]) {
      expect(p).toContain(`bash scripts/team/request.sh mark ${ID} <status>`);
      expect(p).toContain("In loop mode never ask a question");
      expect(p).toContain("First look at what the request was waiting for");
      expect(p).toContain("by section, never all of it");
      expect(p).not.toContain("docs/process/protocol.md");
      expect(p).not.toContain("docs/process/board.md");
    }
  });

  it("only prints the command under TEAM_DRY_RUN=1", () => {
    setup("running");
    const r = loop({ TEAM_DRY_RUN: "1" });
    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(0);
    expect(r.out).toContain(
      `${join(tmp, "claude-stub")} -p --model "opus" --permission-mode auto "Read`,
    );
  });
});
