import { describe, expect, it } from "vitest";
import { KEY, setup } from "./helpers.ts";

const COMMANDS = [
  "check",
  "linear board",
  "linear board mine",
  "linear board inflight",
  "linear board needs",
  "linear next",
  "linear show ACME-14",
  "linear show ACME-14 Plan",
  "linear show ACME-14 body",
  "linear find work",
];

describe("the read commands", () => {
  it.each(COMMANDS)("%s fails in one line, without the key, when Linear is down", async (args) => {
    const r = await (await setup()).down(args);
    expect(r.code).toBe(1);
    expect(r.out).toBe("FAILED Linear cannot be reached (ECONNREFUSED)\n");
    expect(r.out + r.err).not.toContain(KEY);
  });

  it.each(COMMANDS)("%s says when to try again after a rate limit", async (args) => {
    const s = await setup();
    s.fake.fail({ kind: "rate_limit", retryAfterSec: 3600 });
    const r = await s.run(args);
    expect(r.code).toBe(1);
    expect(r.out).toContain("too many requests; nothing was changed; try again in 3600 seconds");
  });

  it.each(COMMANDS)("%s changes nothing in Linear", async (args) => {
    const s = await setup();
    const before = structuredClone(s.world);
    await s.run(args);
    expect(s.world).toEqual(before);
  });
});
