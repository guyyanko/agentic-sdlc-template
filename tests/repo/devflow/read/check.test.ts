import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACME_CONFIG, KEY, type Setup, setup, uid } from "./helpers.ts";

const NO_ENV_KEY = { DEVFLOW_LINEAR_KEY: "" };

function keyFile(s: Setup, mode: number): void {
  mkdirSync(join(s.home, ".config", "devflow"), { recursive: true });
  writeFileSync(join(s.home, ".config", "devflow", "linear.key"), `${KEY}\n`, { mode });
}

const config = (linear: object) => ({
  ...ACME_CONFIG,
  linear: { ...ACME_CONFIG.linear, ...linear },
});

describe("devflow check", () => {
  it("answers in one line, with the key from the environment", async () => {
    const s = await setup();
    const r = await s.run("check");
    expect(r).toMatchObject({
      code: 0,
      err: "",
      out: `OK check workspace acme, you are ada (${uid(2, 1)}), key from the environment\n`,
    });
  });

  it("says the key came from a file", async () => {
    const s = await setup();
    keyFile(s, 0o600);
    expect((await s.run("check", NO_ENV_KEY)).out).toContain("key from a file\n");
  });

  it("refuses a key file that others can read, without asking Linear", async () => {
    const s = await setup();
    keyFile(s, 0o644);
    const r = await s.run("check", NO_ENV_KEY);
    expect(r).toMatchObject({ code: 1, out: expect.stringMatching(/^REFUSED others/) });
    expect(r.out + r.err).not.toContain(KEY);
    expect(s.fake.requests).toEqual([]);
  });

  it("refuses a user who is not in me, naming the id and the file", async () => {
    const s = await setup();
    const r = await s.run("check", { DEVFLOW_ME: "" });
    expect(r).toMatchObject({
      code: 1,
      out: `REFUSED this key is user ${uid(2, 1)}: add it to "me" in ~/.config/devflow/settings.json\n`,
    });
  });

  it("refuses another workspace", async () => {
    const s = await setup({ config: config({ workspace: "other" }) });
    const r = await s.run("check");
    expect(r.out).toBe(
      'REFUSED the key opens the workspace "acme", but devflow.config.json names "other"\n',
    );
  });

  it("refuses a state the team does not have", async () => {
    const s = await setup({
      config: config({ states: { ...ACME_CONFIG.linear.states, done: "Shipped" } }),
    });
    const r = await s.run("check");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^REFUSED devflow.config.json names states/);
    expect(r.err).toContain('no state "Shipped"');
  });

  it("notes missing labels on stderr, names setup, and reads the labels once per miss", async () => {
    const s = await setup();
    s.world.labels = s.world.labels.filter((l) => !["web", "db"].includes(l.name));
    const r = await s.run("check");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^OK check /);
    expect(r.err).toBe("note: labels not found: web, db; see devflow linear setup\n");
    expect(s.fake.requests.filter((q) => q.operation === "IdsLabels")).toHaveLength(1);
  });

  it("fails for a team that is not there", async () => {
    const s = await setup({ config: config({ team: "NOPE" }) });
    const r = await s.run("check");
    expect(r).toMatchObject({
      code: 1,
      out: expect.stringMatching(/^FAILED no team with the key/),
    });
  });

  it("says that a label is there twice, and does not send that one to setup", async () => {
    const s = await setup();
    const web = s.world.labels.find((l) => l.name === "web");
    s.world.labels.push({ ...(web as NonNullable<typeof web>), id: uid(4, 90) });
    const r = await s.run("check");
    expect(r.code).toBe(0);
    expect(r.err).toBe('note: label "web" is there 2 times: "web", "web"\n');
  });

  it("does not say the team lacks a state that is there twice", async () => {
    const s = await setup();
    const done = s.world.states.find((st) => st.name === "Done");
    s.world.states.push({ ...(done as NonNullable<typeof done>), id: uid(3, 90) });
    const r = await s.run("check");
    expect(r.out).toBe(
      "REFUSED devflow.config.json has state names that do not each match one state\n",
    );
    expect(r.err).toContain('state "Done" is there 2 times');
  });

  it("asks Linear each time, not the remembered names", async () => {
    const s = await setup();
    await s.run("check");
    s.world.states = s.world.states.filter((st) => st.name !== "In Review");
    expect((await s.run("check")).code).toBe(1);
  });

  it("fails when the lookup of a name is refused, instead of calling the name missing", async () => {
    const s = await setup();
    s.fake.fail({ operation: "IdsLabels", kind: "graphql_error" });
    const r = await s.run("check");
    expect(r).toMatchObject({ code: 1, out: expect.stringMatching(/^FAILED Linear refused/) });
  });

  it("fails when Linear cannot be reached or does not take the key", async () => {
    const s = await setup();
    const down = await s.down("check");
    expect(down).toMatchObject({ code: 1, out: expect.stringMatching(/^FAILED Linear cannot/) });
    s.fake.fail({ kind: "forbidden" });
    expect((await s.run("check")).out).toMatch(/^FAILED /);
  });

  it("takes no arguments", async () => {
    expect((await (await setup()).run("check now")).code).toBe(2);
  });
});

describe("devflow check with a settings folder of its own", () => {
  it("names that folder's settings file", async () => {
    const s = await setup();
    const r = await s.run("check", {
      DEVFLOW_ME: "",
      XDG_CONFIG_HOME: join(s.home, "cfg"),
      DEVFLOW_LINEAR_KEY: KEY,
    });
    expect(r.out).toContain(`add it to "me" in ${join(s.home, "cfg", "devflow", "settings.json")}`);
  });
});
