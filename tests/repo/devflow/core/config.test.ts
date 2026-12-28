import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findRoot, loadConfig, parseConfig } from "../../../../scripts/devflow/core/config.ts";
import { cleanup, EXAMPLE, minimal, project, put, SHAPED, temp, thrown } from "./helpers.ts";

afterAll(cleanup);

// biome-ignore lint/suspicious/noExplicitAny: tests bend the file into wrong shapes
const bent = (change: (c: any) => void) => {
  const c = minimal();
  change(c);
  return c;
};
const problems = (value: unknown, root = temp()) =>
  thrown(() => parseConfig(value, root)).details as string[];

describe("devflow.config.json", () => {
  it("is found from a folder below the project", () => {
    const root = project();
    const deep = join(root, "a/b");
    mkdirSync(deep, { recursive: true });
    expect(findRoot(deep)).toBe(root);
  });

  it("refuses when there is none here or above", () => {
    expect(thrown(() => findRoot(temp()))).toMatchObject({
      name: "Refusal",
      message: "no devflow.config.json here or above; see devflow.config.example.json",
    });
  });

  it("fills in the defaults", () => {
    const config = parseConfig(minimal(), temp());
    expect(config.linear.workspace).toBeUndefined();
    expect(config.linear.labels.types.task).toBe("task");
    expect(config.linear.labels.kinds).toEqual({ feat: "feat", "bug-fix": "bug-fix" });
    expect(config.linear.labels.sizes).toEqual({
      small: "small",
      medium: "medium",
      large: "large",
    });
    expect(config.linear.labels.areas).toEqual({});
    expect(config.linear.projects).toEqual({ ignore: [], requiredFor: ["workPackage"] });
    expect(config.linear.sections).toEqual(["Spec", "Design", "Plan", "Handoff"]);
    expect(config.limits).toEqual({
      outputChars: 4000,
      outputLines: 80,
      listItems: 30,
      fileBytes: 200000,
      maxWaitSec: 20,
      fullRefreshHours: 24,
    });
    expect(config.folders).toEqual({ out: ".build/devflow" });
  });

  it("loads the example file as it is written", () => {
    const root = temp();
    put(join(root, "devflow.config.json"), readFileSync(EXAMPLE));
    expect(loadConfig(root)).toEqual(JSON.parse(readFileSync(EXAMPLE, "utf8")));
  });

  it("lists every problem at once with its path", () => {
    const value = bent((c) => {
      c.version = 2;
      c.name = "Acme App";
      delete c.linear.team;
      delete c.linear.states.done;
      c.linear.states.todo = " ";
      delete c.linear.labels.types.needsYou;
      c.linear.labels.kinds = { "": "x", feat: 3 };
      c.linear.projects = { requiredFor: ["epic"], ignore: "Harbor" };
      c.linear.sections = [""];
      c.limits = { listItems: 0, maxWaitSec: -1, outputLines: 1.5 };
      c.extra = 1;
      c.linear.states.doing = "Doing";
    });
    const error = thrown(() => parseConfig(value, temp()));
    expect(error.message).toBe("devflow.config.json has 16 problems, listed on stderr");
    expect(error.details?.sort()).toEqual(
      [
        "extra: unknown field",
        "version: must be 1",
        "name: small letters, digits and dashes, at most 41 characters",
        "linear.team: missing",
        "linear.states.doing: unknown field",
        "linear.states.done: missing",
        "linear.states.todo: must not be empty",
        "linear.labels.types.needsYou: missing",
        "linear.labels.kinds: has an empty word",
        "linear.labels.kinds.feat: must be text",
        "linear.projects.requiredFor: only request, workPackage, needsYou, task",
        "linear.projects.ignore: must be a list",
        "linear.sections[0]: must not be empty",
        "limits.outputLines: must be a whole number, 1 or more",
        "limits.listItems: must be a whole number, 1 or more",
        "limits.maxWaitSec: must be a whole number, 0 or more",
      ].sort(),
    );
  });

  const MAXIMA = {
    outputChars: 100_000,
    outputLines: 2000,
    listItems: 500,
    fileBytes: 10_000_000,
    maxWaitSec: 600,
    fullRefreshHours: 8760,
  };
  const limited = (limits: object) =>
    bent((c) => {
      c.limits = limits;
    });

  it.each(Object.entries(MAXIMA))("accepts limits.%s of %i and refuses one more", (field, max) => {
    const config = parseConfig(limited({ [field]: max }), temp());
    expect(config.limits[field as keyof typeof MAXIMA]).toBe(max);
    expect(problems(limited({ [field]: max + 1 }))).toEqual([
      `limits.${field}: must be ${max} or less`,
    ]);
  });

  it("names every missing required part of an empty file", () => {
    expect(problems({})).toEqual(
      expect.arrayContaining([
        "version: missing",
        "name: missing",
        "linear: missing",
        "linear.team: missing",
        "linear.states.backlog: missing",
        "linear.labels.types.request: missing",
        "linear.labels.types.workPackage: missing",
      ]),
    );
  });

  it.each(["key", "keyFile", "token", "url", "endpoint", "TOKEN"])(
    "refuses a %s field at any level with its own message, without its value",
    (field) => {
      for (const value of [
        bent((c) => {
          c[field] = "secret-value";
        }),
        bent((c) => {
          c.linear.labels.areas = { [field]: "secret-value" };
        }),
        bent((c) => {
          c.limits = { deep: [{ [field]: "secret-value" }] };
        }),
      ]) {
        const found = problems(value);
        expect(found.join()).toContain(
          `${field}: this file can never set a key, a key path or an address`,
        );
        expect(found.join()).not.toContain("secret-value");
      }
    },
  );

  it("does not quote a file that is not JSON", () => {
    const root = temp();
    put(join(root, "devflow.config.json"), `{ ${SHAPED}`);
    const error = thrown(() => loadConfig(root));
    expect(error.message).toBe("devflow.config.json cannot be read as JSON");
  });

  const out = (path: string) =>
    bent((c) => {
      c.folders = { out: path };
    });

  it.each(["../out", "a/../../out", "a/.."])('refuses folders.out "%s"', (path) => {
    expect(problems(out(path))).toEqual(['folders.out: must not hold ".."']);
  });

  it("refuses an absolute folders.out, even inside the project", () => {
    const root = temp();
    expect(problems(out(join(root, "out")), root)).toEqual([
      "folders.out: must be relative to the project",
    ]);
  });

  it("refuses a folders.out that is, or goes through, a link leaving the root", () => {
    const root = temp();
    symlinkSync(temp(), join(root, "away"));
    symlinkSync(join(root, "nowhere-at-all"), join(root, "dangling"));
    symlinkSync(root, join(root, "self"));
    for (const path of ["away", "away/deeper", "dangling", "self", "."]) {
      expect(problems(out(path), root)).toEqual([
        "folders.out: must stay inside the project, below its root",
      ]);
    }
  });

  it("accepts a folders.out through a link that stays inside", () => {
    const root = temp();
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "alias"));
    expect(parseConfig(out("alias/out"), root).folders.out).toBe("alias/out");
  });

  const PROTECTED =
    "folders.out: must not lie in .git, .claude, .githooks, .github or scripts/devflow";

  it.each([
    ".git",
    ".git/hooks",
    ".claude/commands",
    ".githooks",
    ".github/x",
    "packages/a/.claude",
    "scripts",
    "scripts/devflow",
    "scripts/devflow/out",
    "packages/a/scripts",
    ".CLAUDE/x",
    "Scripts/DevFlow",
    "packages/a/.CLAUDE",
    "sub/Scripts/DevFlow/out",
  ])('refuses folders.out "%s"', (path) => {
    expect(problems(out(path))).toEqual([PROTECTED]);
  });

  it.each([".build/devflow", "scripts/notes", "claude/out", "github"])(
    'accepts folders.out "%s"',
    (path) => {
      expect(parseConfig(out(path), temp()).folders.out).toBe(path);
    },
  );

  it("refuses a folders.out that is a link into .claude", () => {
    const root = temp();
    mkdirSync(join(root, ".claude/commands"), { recursive: true });
    symlinkSync(join(root, ".claude/commands"), join(root, "notes"));
    expect(problems(out("notes"), root)).toEqual([PROTECTED]);
  });

  it("refuses a folders.out that is a link into a protected folder further down", () => {
    const root = temp();
    mkdirSync(join(root, "packages/a/.claude"), { recursive: true });
    symlinkSync(join(root, "packages/a/.claude"), join(root, "notes"));
    expect(problems(out("notes"), root)).toEqual([PROTECTED]);
  });

  it.each([
    ["there", true],
    ["not there yet", false],
  ])("refuses the folder that .claude is a link to, when it is %s", (_, made) => {
    const root = temp();
    if (made) mkdirSync(join(root, "agents"));
    symlinkSync("agents", join(root, ".claude"));
    expect(problems(out("agents/x"), root)).toEqual([PROTECTED]);
    expect(problems(out("Agents"), root)).toEqual([PROTECTED]);
  });

  it("counts only the part below the root, so a project in .claude/worktrees works", () => {
    const root = join(temp(), ".claude/worktrees/a");
    mkdirSync(root, { recursive: true });
    expect(parseConfig(minimal(), root).folders.out).toBe(".build/devflow");
  });
});
