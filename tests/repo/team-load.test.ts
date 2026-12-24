import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "..", "..", "scripts", "team", "load.sh");

function run(args: string[], env: Record<string, string>) {
  const r = spawnSync("bash", [script, ...args], {
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
    timeout: 20_000,
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

describe("scripts/team/load.sh", () => {
  it("reproduces v0 on 10 cores: 4 default devs, 6 max, full at 60, hold at 150", () => {
    const r = run([], { TEAM_CORES: "10", TEAM_LOADAVG: "2.5 30" });
    expect(r.code).toBe(0);
    expect(r.out).toBe("cores=10 load1=2.5 load5=30 devs=6 merge=go full=60 hold=150");
  });

  it("devs: max below full, default between, none above hold", () => {
    const base = { TEAM_CORES: "10" };
    expect(run(["devs"], { ...base, TEAM_LOADAVG: "1 30" }).out).toBe("6");
    expect(run(["devs"], { ...base, TEAM_LOADAVG: "1 100" }).out).toBe("4");
    expect(run(["devs"], { ...base, TEAM_LOADAVG: "1 160" }).out).toBe("0");
  });

  it("4 cores: defaults 1 and 2, thresholds 24 and 60", () => {
    const base = { TEAM_CORES: "4", TEAM_LOADAVG: "1 1" };
    const r = run([], base);
    expect(r.out).toBe("cores=4 load1=1 load5=1 devs=2 merge=go full=24 hold=60");
    expect(run(["devs"], { ...base, TEAM_LOADAVG: "1 30" }).out).toBe("1");
  });

  it("clamps: 1 core still gets one dev, 64 cores stop at 4 and 6", () => {
    expect(run(["devs"], { TEAM_CORES: "1", TEAM_LOADAVG: "0 10" }).out).toBe("1");
    expect(run(["devs"], { TEAM_CORES: "64", TEAM_LOADAVG: "0 500" }).out).toBe("4");
    expect(run(["devs"], { TEAM_CORES: "64", TEAM_LOADAVG: "0 1" }).out).toBe("6");
  });

  it("env overrides for devs and per-core thresholds work", () => {
    const r = run([], {
      TEAM_CORES: "10",
      TEAM_LOADAVG: "1 20",
      TEAM_DEVS_DEFAULT: "3",
      TEAM_DEVS_MAX: "5",
      TEAM_LOAD_FULL_PER_CORE: "1",
      TEAM_LOAD_HOLD_PER_CORE: "2",
    });
    expect(r.out).toBe("cores=10 load1=1 load5=20 devs=3 merge=go full=10 hold=20");
    expect(
      run(["devs"], {
        TEAM_CORES: "10",
        TEAM_LOADAVG: "1 5",
        TEAM_DEVS_MAX: "5",
        TEAM_LOAD_FULL_PER_CORE: "1",
      }).out,
    ).toBe("5");
  });

  it("merge=wait when load1 is at or above hold", () => {
    const r = run([], { TEAM_CORES: "10", TEAM_LOADAVG: "150 10" });
    expect(r.out).toContain("merge=wait");
  });

  it("wait-merge returns at once when load1 is below hold", () => {
    const t = Date.now();
    const r = run(["wait-merge"], { TEAM_CORES: "10", TEAM_LOADAVG: "5 5" });
    expect(r.code).toBe(0);
    expect(Date.now() - t).toBeLessThan(3000);
  });

  it("wait-merge gives up with exit 1 and a plain message when load stays high", () => {
    const r = run(["wait-merge"], {
      TEAM_CORES: "10",
      TEAM_LOADAVG: "200 200",
      TEAM_POLL_SEC: "1",
      TEAM_WAIT_MAX_SEC: "2",
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("too busy");
  });

  it("prints help and rejects unknown arguments", () => {
    expect(run(["--help"], {}).out).toContain("wait-merge");
    expect(run(["bogus"], {}).code).toBe(2);
  });
});
