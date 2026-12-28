import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../../../../scripts/devflow/cli.ts";
import type { Ctx } from "../../../../scripts/devflow/core/context.ts";
import { Failure, Refusal, UsageError } from "../../../../scripts/devflow/core/output.ts";
import { cleanup, home, KEY, project, SHAPED, temp } from "./helpers.ts";

// Stand-ins, so these tests stay true when the real commands arrive.
const calls = vi.hoisted(() => [] as string[]);
const work = vi.hoisted(() => ({ run: async (_ctx: unknown): Promise<void> => {} }));
vi.mock("../../../../scripts/devflow/commands/check.ts", () => ({
  command: {
    needsConfig: true,
    live: true,
    usage: "usage of check",
    run: async (ctx: unknown) => {
      calls.push("run");
      await work.run(ctx);
    },
  },
}));
vi.mock("../../../../scripts/devflow/commands/install.ts", () => ({
  command: {
    needsConfig: false,
    live: false,
    usage: "usage of install",
    run: async (ctx: unknown) => {
      calls.push("run");
      await work.run(ctx);
    },
  },
}));
vi.mock("../../../../scripts/devflow/linear/queue.ts", () => ({
  flushQueue: async () => {
    calls.push("flush");
  },
}));

afterAll(cleanup);
beforeEach(() => {
  calls.length = 0;
  work.run = async () => {};
});

async function run(argv: string[], cwd = project(), env: NodeJS.ProcessEnv = { HOME: home() }) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { cwd, env, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err };
}
const throws = (error: unknown) => {
  work.run = async () => {
    throw error;
  };
};

describe("main", () => {
  it("empties the queue before a live command and not before install", async () => {
    expect((await run(["check"])).code).toBe(0);
    expect(calls).toEqual(["flush", "run"]);
    calls.length = 0;
    expect((await run(["install"], temp())).code).toBe(0);
    expect(calls).toEqual(["run"]);
  });

  it("gives install its folder as root and no settings, state or key", async () => {
    const dir = temp();
    const seen: string[] = [];
    work.run = async (given) => {
      const ctx = given as Ctx;
      seen.push(ctx.root);
      for (const read of [() => ctx.config, () => ctx.state, () => ctx.clientOptions()]) {
        try {
          read();
          seen.push("read");
        } catch (e) {
          seen.push((e as Error).name);
        }
      }
    };
    await run(["install"], dir);
    expect(seen).toEqual([dir, "Failure", "Failure", "Failure"]);
  });

  it("answers a Refusal with REFUSED, its details on stderr, exit 1", async () => {
    throws(new Refusal("no", ["first", "second"]));
    expect(await run(["check"])).toEqual({
      code: 1,
      out: ["REFUSED no"],
      err: ["first", "second"],
    });
  });

  it("answers a Failure and a LinearError with FAILED and their message", async () => {
    throws(new Failure("it broke"));
    expect(await run(["check"])).toEqual({ code: 1, out: ["FAILED it broke"], err: [] });
    const linear = Object.assign(new Error("Linear said no"), { name: "LinearError" });
    throws(linear);
    expect((await run(["check"])).out).toEqual(["FAILED Linear said no"]);
  });

  it("prints the details of a Failure on stderr, redacted", async () => {
    throws(Object.assign(new Failure("CONFLICT"), { details: ["a file", `key ${SHAPED}`] }));
    expect(await run(["check"])).toEqual({
      code: 1,
      out: ["FAILED CONFLICT"],
      err: ["a file", "key [key]"],
    });
  });

  it("answers a UsageError with its words and the usage on stderr, exit 2", async () => {
    throws(new UsageError("which issue?"));
    expect(await run(["check"])).toEqual({
      code: 2,
      out: [],
      err: ["which issue?", "usage of check"],
    });
  });

  it("answers any other error with one line and no stack", async () => {
    throws(new TypeError("x is not\nat somewhere"));
    expect(await run(["check"])).toEqual({
      code: 1,
      out: ["FAILED unexpected: x is not at somewhere"],
      err: [],
    });
    throws("just text");
    expect((await run(["check"])).out).toEqual(["FAILED unexpected: just text"]);
  });

  it("shows [key] for a key in an error, though the command never asked for it", async () => {
    throws(new Error(`bad ${KEY} here`));
    expect((await run(["check"])).out).toEqual(["FAILED unexpected: bad [key] here"]);
  });

  it("shows [key] for the variable's key and for key-shaped text on both streams", async () => {
    work.run = async (given) => {
      const ctx = given as Ctx;
      ctx.out(`a variable-key-not-real b ${SHAPED}`);
      ctx.err("variable-key-not-real");
    };
    const env = { HOME: temp(), DEVFLOW_LINEAR_KEY: "variable-key-not-real" };
    const result = await run(["check"], project(), env);
    expect([result.out, result.err]).toEqual([["a [key] b [key]"], ["[key]"]]);
  });

  it("shows [key] for the key a command read from the file", async () => {
    work.run = async (given) => {
      const ctx = given as Ctx;
      ctx.out(`sent ${ctx.clientOptions().key}`);
    };
    expect((await run(["check"])).out).toEqual(["sent [key]"]);
  });

  it("leaves no part of a key that an over-long error line would cut", async () => {
    throws(new Error(`${"a".repeat(170)} ${KEY}`));
    const [line] = (await run(["check"])).out;
    expect(line).not.toContain("test-k");
  });

  it("refuses when there is no settings file, before the command runs", async () => {
    const result = await run(["check"], temp());
    expect(result.code).toBe(1);
    expect(result.out[0]).toMatch(/^REFUSED no devflow\.config\.json/);
    expect(calls).toEqual([]);
  });
});
