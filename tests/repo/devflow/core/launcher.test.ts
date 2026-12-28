import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HELP, LINEAR_HELP } from "../../../../scripts/devflow/cli.ts";
import { cleanup, put, temp } from "./helpers.ts";

afterAll(cleanup);

const DEVFLOW = join(import.meta.dirname, "../../../../scripts/devflow");

function launch(args: string[], path = process.env.PATH as string) {
  const dir = temp();
  return spawnSync("bash", [join(DEVFLOW, "devflow.sh"), ...args], {
    cwd: dir,
    env: { PATH: path, HOME: dir },
    encoding: "utf8",
  });
}

/** A `node` that only knows its version. */
function oldNode(version: string): string {
  const bin = temp();
  put(join(bin, "node"), `#!/bin/sh\necho ${version}\n`, 0o755);
  return `${bin}:/usr/bin:/bin`;
}

describe("devflow.sh", () => {
  it("runs cli.ts beside it, with nothing on stderr", () => {
    expect(launch(["--help"])).toMatchObject({ status: 0, stdout: `${HELP}\n`, stderr: "" });
    expect(launch(["linear", "--help"]).stdout).toBe(`${LINEAR_HELP}\n`);
  });

  it("passes the exit code on", () => {
    expect(launch(["nothing"]).status).toBe(2);
  });

  it.each(["v24.1.0", "v22.18.0", "v18.0.0", ""])("prints one line and exits 1 with %j", (v) => {
    expect(launch(["--help"], oldNode(v))).toMatchObject({
      status: 1,
      stdout: "FAILED devflow needs Node 24.2 or newer\n",
      stderr: "",
    });
  });

  it.each(["v24.2.0", "v25.0.0"])("starts node with %s", (v) => {
    expect(launch(["--help"], oldNode(v)).stdout).toBe(`${v}\n`);
  });

  it("has a VERSION file holding 0.2.0", () => {
    expect(readFileSync(join(DEVFLOW, "VERSION"), "utf8")).toBe("0.2.0\n");
  });
});
