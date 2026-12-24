import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "..", "..", "scripts", "team", "disk-check.sh");

let dir: string;
let log: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "team-disk-test-"));
  log = join(dir, "docker.log");
  const stub = join(dir, "docker");
  writeFileSync(stub, `#!/bin/sh\necho "$@" >> "${log}"\n`);
  chmodSync(stub, 0o755);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(free: number, args: string[] = []) {
  rmSync(log, { force: true });
  const r = spawnSync("bash", [script, ...args], {
    env: { PATH: `${dir}:${process.env.PATH ?? ""}`, TEAM_FREE_GB: String(free) },
    encoding: "utf8",
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { code: r.status, out: r.stdout.trim(), err: r.stderr, calls };
}

describe("scripts/team/disk-check.sh", () => {
  it("prints OK and runs nothing when there is enough space", () => {
    const r = run(40);
    expect(r.code).toBe(0);
    expect(r.out).toBe("OK free=40GB");
    expect(r.calls).toEqual([]);
  });

  it("below the prune line it prunes only the build cache, oldest first, then reports", () => {
    const r = run(20);
    expect(r.code).toBe(0);
    expect(r.out).toBe("OK free=20GB");
    expect(r.calls).toEqual([
      "builder prune -a -f --filter until=24h",
      "builder prune -a -f --filter until=6h",
      "builder prune -a -f --filter until=1h",
    ]);
  });

  it("below the hold line it prints HOLD and exits 1", () => {
    const r = run(10);
    expect(r.code).toBe(1);
    expect(r.out).toBe("HOLD free=10GB");
    for (const c of r.calls) expect(c.startsWith("builder prune")).toBe(true);
  });

  it("--check-only never calls docker and says LOW or HOLD", () => {
    expect(run(40, ["--check-only"])).toMatchObject({ code: 0, out: "OK free=40GB", calls: [] });
    const low = run(20, ["--check-only"]);
    expect(low.code).toBe(0);
    expect(low.out.split("\n").pop()).toBe("LOW free=20GB");
    expect(low.out).toContain("Would free the Docker build cache");
    expect(low.calls).toEqual([]);
    const hold = run(10, ["--check-only"]);
    expect(hold.code).toBe(1);
    expect(hold.out.split("\n").pop()).toBe("HOLD free=10GB");
    expect(hold.calls).toEqual([]);
  });

  it("honours the threshold settings", () => {
    const r = spawnSync("bash", [script, "--check-only"], {
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        TEAM_FREE_GB: "50",
        TEAM_DISK_PRUNE_GB: "60",
        TEAM_DISK_HOLD_GB: "55",
      },
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stdout.trim().split("\n").pop()).toBe("HOLD free=50GB");
  });

  it("prints --help and rejects unknown options", () => {
    const h = spawnSync("bash", [script, "--help"], { encoding: "utf8" });
    expect(h.status).toBe(0);
    expect(h.stdout).toContain("--check-only");
    expect(spawnSync("bash", [script, "--nope"], { encoding: "utf8" }).status).toBe(2);
  });

  it("holds, and prunes nothing, when the free space is not a number", () => {
    for (const args of [[], ["--check-only"]]) {
      rmSync(log, { force: true });
      const r = spawnSync("bash", [script, ...args], {
        env: { PATH: `${dir}:${process.env.PATH ?? ""}`, TEAM_FREE_GB: "abc" },
        encoding: "utf8",
      });
      expect(r.status).toBe(1);
      expect(r.stdout.trim()).toBe("HOLD free=unknown");
      expect(existsSync(log)).toBe(false);
    }
  });

  it("holds when df fails and gives no number", () => {
    const dfDir = join(dir, "broken-df");
    mkdirSync(dfDir, { recursive: true });
    writeFileSync(join(dfDir, "df"), "#!/bin/sh\necho 'df: cannot read' >&2\nexit 1\n");
    chmodSync(join(dfDir, "df"), 0o755);
    const r = spawnSync("bash", [script, "--check-only"], {
      env: { PATH: `${dfDir}:${dir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stdout.trim()).toBe("HOLD free=unknown");
  });
});
