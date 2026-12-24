import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The pre-push hook gets one line per ref on stdin: <local ref> <local sha> <remote ref> <remote sha>.
const hook = join(import.meta.dirname, "..", "..", ".githooks", "pre-push");
const A = "1".repeat(40);
const B = "2".repeat(40);
const ZERO = "0".repeat(40);

function push(lines: string[], more: Record<string, string> = {}) {
  const r = spawnSync("sh", [hook, "origin", "git@github.com:example/market.git"], {
    input: `${lines.join("\n")}\n`,
    env: { PATH: process.env.PATH ?? "", ...more },
    encoding: "utf8",
  });
  return { code: r.status, err: r.stderr };
}

describe(".githooks/pre-push", () => {
  it("blocks a push to main and says how changes reach main", () => {
    const r = push([`refs/heads/x ${A} refs/heads/main ${B}`]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Pushing straight to main is blocked in this repo.");
  });

  it("blocks deleting main, also when other refs go in the same push", () => {
    expect(push([`(delete) ${ZERO} refs/heads/main ${B}`]).code).toBe(1);
    for (const lines of [
      [
        `refs/heads/build/x ${A} refs/heads/build/x ${ZERO}`,
        `refs/heads/main ${A} refs/heads/main ${B}`,
      ],
      [
        `refs/heads/main ${A} refs/heads/main ${B}`,
        `refs/heads/build/x ${A} refs/heads/build/x ${ZERO}`,
      ],
    ]) {
      expect(push(lines).code).toBe(1);
    }
  });

  it("lets build/* branches and claims through", () => {
    expect(push([`refs/heads/build/20260101-x ${A} refs/heads/build/20260101-x ${B}`]).code).toBe(
      0,
    );
    expect(push([`${A} ${A} refs/heads/claim/db-schema ${ZERO}`]).code).toBe(0);
  });

  it("lets main through only with ALLOW_MAIN_PUSH=1, and warns", () => {
    const r = push([`refs/heads/main ${A} refs/heads/main ${B}`], { ALLOW_MAIN_PUSH: "1" });
    expect(r.code).toBe(0);
    expect(r.err).toContain("ALLOW_MAIN_PUSH=1");
  });
});
