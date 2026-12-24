import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";
import { parse } from "yaml";

// Unit runs skip `*.integration.test.ts`, and `pnpm test:integration` runs only the packages that
// have a `test:integration` script. A test file outside both would pass review and never run.
const root = join(import.meta.dirname, "..", "..");
const SKIP_DIRS = new Set([
  ".git",
  ".build",
  ".next",
  "node_modules",
  "dist",
  "coverage",
  "test-results",
  "playwright-report",
]);

interface WorkspacePackage {
  /** Relative to the repository root, with "/". */
  dir: string;
  /** What `test:integration` runs, or undefined when the package has no such script. */
  integration?: { include: string[]; exclude: string[] };
}

/** Test files that no command runs. Paths are relative to the repository root, with "/". */
function strandedTests(files: readonly string[], packages: readonly WorkspacePackage[]) {
  const problems: string[] = [];
  for (const file of files) {
    if (file.endsWith(".container.test.ts")) {
      problems.push(
        `${file}: *.container.test.ts is not a kind of test here (nothing set up runs it): rename it`,
      );
      continue;
    }
    if (!file.endsWith(".integration.test.ts")) continue;
    const pkg = packages
      .filter((p) => file.startsWith(`${p.dir}/`))
      .sort((a, b) => b.dir.length - a.dir.length)[0];
    if (!pkg) {
      problems.push(`${file}: not inside a workspace package`);
    } else if (!pkg.integration) {
      problems.push(`${file}: ${pkg.dir} has no test:integration script`);
    } else {
      const path = file.slice(pkg.dir.length + 1);
      const { include, exclude } = pkg.integration;
      const runs =
        include.some((g) => matchesGlob(path, g)) && !exclude.some((g) => matchesGlob(path, g));
      if (!runs) problems.push(`${file}: the test:integration config of ${pkg.dir} leaves it out`);
    }
  }
  return problems;
}

// Other checkouts of this repository (agents' task worktrees), each checked by its own run.
const WORKTREES = ".claude/worktrees";

/** The files of the checkout at `top`, as paths relative to it, with "/". */
function walk(top: string, dir = top): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const path = relative(top, join(dir, d.name)).split(sep).join("/");
    if (d.isDirectory()) {
      return SKIP_DIRS.has(d.name) || path === WORKTREES ? [] : walk(top, join(dir, d.name));
    }
    return [path];
  });
}

async function workspacePackages(): Promise<WorkspacePackage[]> {
  const patterns = (
    parse(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8")) as {
      packages: string[];
    }
  ).packages;
  const dirs = patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) throw new Error(`unsupported workspace pattern ${pattern}`);
    const parent = pattern.slice(0, -2);
    // A project may have no such folder yet.
    if (!existsSync(join(root, parent))) return [];
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(root, parent, d.name, "package.json")))
      .map((d) => `${parent}/${d.name}`);
  });
  return Promise.all(
    dirs.map(async (dir) => {
      const pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as {
        scripts?: Record<string, string>;
      };
      const script = pkg.scripts?.["test:integration"];
      if (script === undefined) return { dir };
      const configFile = /--config\s+(\S+)/.exec(script)?.[1] ?? "vitest.config.ts";
      const config = (await import(join(root, dir, configFile))).default as {
        test?: { include?: string[]; exclude?: string[] };
      };
      return {
        dir,
        integration: {
          include: config.test?.include ?? configDefaults.include,
          exclude: config.test?.exclude ?? configDefaults.exclude,
        },
      };
    }),
  );
}

describe("strandedTests", () => {
  const packages: WorkspacePackage[] = [
    { dir: "packages/db", integration: { include: ["src/**/*.integration.test.ts"], exclude: [] } },
    { dir: "apps/web" },
  ];

  it("accepts an integration test that its package's integration config includes", () => {
    expect(strandedTests(["packages/db/src/a.integration.test.ts"], packages)).toEqual([]);
  });

  it("flags an integration test in a package without a test:integration script", () => {
    expect(strandedTests(["apps/web/src/a.integration.test.ts"], packages)).toEqual([
      "apps/web/src/a.integration.test.ts: apps/web has no test:integration script",
    ]);
  });

  it("flags an integration test the config leaves out, or that is outside every package", () => {
    expect(
      strandedTests(
        ["packages/db/test/a.integration.test.ts", "tests/a.integration.test.ts"],
        [...packages],
      ),
    ).toEqual([
      "packages/db/test/a.integration.test.ts: the test:integration config of packages/db leaves it out",
      "tests/a.integration.test.ts: not inside a workspace package",
    ]);
  });

  it("flags every container test, since nothing runs them", () => {
    expect(strandedTests(["packages/db/src/a.container.test.ts"], packages)).toHaveLength(1);
  });

  it("ignores ordinary unit tests", () => {
    expect(strandedTests(["apps/web/src/a.test.ts", "tests/repo/a.test.ts"], packages)).toEqual([]);
  });
});

describe("walk", () => {
  it("leaves out only the checkout's own .claude/worktrees, even when the checkout is such a worktree", () => {
    const tmp = mkdtempSync(join(tmpdir(), "test-placement-"));
    try {
      const checkout = join(tmp, ".claude", "worktrees", "agent");
      const kept = [".claude/other/b.integration.test.ts", "packages/x/a.integration.test.ts"];
      for (const file of [...kept, ".claude/worktrees/probe/packages/x/a.integration.test.ts"]) {
        mkdirSync(dirname(join(checkout, file)), { recursive: true });
        writeFileSync(join(checkout, file), "");
      }
      expect(walk(checkout).sort()).toEqual(kept);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("the test files in this repository", () => {
  it("each run under some command", async () => {
    const files = walk(root).filter((f) => f.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(0);
    expect(strandedTests(files, await workspacePackages())).toEqual([]);
  });
});
