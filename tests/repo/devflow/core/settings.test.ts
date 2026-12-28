import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  configHome,
  linearUrl,
  loadSettings,
  stateDir,
  stateHome,
  timeoutMs,
} from "../../../../scripts/devflow/core/settings.ts";
import { cleanup, context, home, KEY, minimal, project, put, temp, thrown } from "./helpers.ts";

afterAll(cleanup);

const ADA = "11111111-1111-4111-8111-111111111111";
const ADA2 = "22222222-2222-4222-8222-22222222222A";

describe("DEVFLOW_LINEAR_URL", () => {
  it("is Linear's address when not set", () => {
    expect(linearUrl({})).toBe("https://api.linear.app/graphql");
  });

  it.each(["http://127.0.0.1:4010/graphql", "http://localhost:4010/", "http://[::1]:4010/graphql"])(
    "accepts %s",
    (url) => {
      expect(linearUrl({ DEVFLOW_LINEAR_URL: url })).toBe(url);
    },
  );

  it.each([
    "https://example.com",
    "http://example.com",
    "http://localhost.example.com",
    "http://127.0.0.1@example.com",
    "http://127.0.0.1.example.com",
    "http://user:pass@127.0.0.1",
    "http://user@127.0.0.1",
    "http://:pass@127.0.0.1",
    "https://127.0.0.1",
    "ftp://localhost",
    "localhost:4010",
    "",
  ])("refuses %j without repeating it", (url) => {
    expect(thrown(() => linearUrl({ DEVFLOW_LINEAR_URL: url }))).toMatchObject({
      name: "Refusal",
      message: "DEVFLOW_LINEAR_URL is for tests only: http to 127.0.0.1, localhost or [::1]",
    });
  });
});

describe("the builder's settings", () => {
  it("gives a time limit of 20000 ms, or what DEVFLOW_TIMEOUT_MS says", () => {
    expect(timeoutMs({})).toBe(20000);
    expect(timeoutMs({ DEVFLOW_TIMEOUT_MS: "50" })).toBe(50);
    for (const bad of ["0", "-1", "1.5", "soon"]) {
      expect(thrown(() => timeoutMs({ DEVFLOW_TIMEOUT_MS: bad })).name).toBe("Refusal");
    }
  });

  const withFile = (text: string) => {
    const dir = temp();
    put(join(dir, ".config/devflow/settings.json"), text);
    return { HOME: dir };
  };

  it("takes me from DEVFLOW_ME first, then from settings.json, else nobody", () => {
    const env = withFile(JSON.stringify({ me: [ADA] }));
    expect(loadSettings(env)).toEqual({ me: [ADA] });
    expect(loadSettings({ ...env, DEVFLOW_ME: ` ${ADA2}, ${ADA}` })).toEqual({
      me: [ADA2.toLowerCase(), ADA],
    });
    expect(loadSettings({ HOME: temp() })).toEqual({ me: [] });
  });

  it.each(["{", "[]", '{"me":"x"}', '{"me":[],"key":"x"}', '{"me":["ada"]}'])(
    "refuses settings.json holding %s",
    (text) => {
      expect(thrown(() => loadSettings(withFile(text))).name).toBe("Refusal");
    },
  );

  it("ignores an XDG folder that is not an absolute path", () => {
    const env = { HOME: "/h", XDG_CONFIG_HOME: "conf", XDG_STATE_HOME: "state" };
    expect(configHome(env)).toBe("/h/.config");
    expect(stateHome(env)).toBe("/h/.local/state");
  });

  it("refuses a settings.json that cannot be read, rather than taking me as nobody", () => {
    const dir = temp();
    mkdirSync(join(dir, ".config/devflow/settings.json"), { recursive: true });
    expect(thrown(() => loadSettings({ HOME: dir }))).toMatchObject({
      name: "Refusal",
      message: "your devflow settings.json cannot be read",
    });
  });

  it("puts the state folder under DEVFLOW_STATE_DIR, XDG_STATE_HOME or ~/.local/state", () => {
    expect(stateDir({ DEVFLOW_STATE_DIR: "/s" }, "/p", "acme-app")).toBe("/s/acme-app");
    expect(stateDir({ XDG_STATE_HOME: "/x", HOME: "/h" }, "/p", "n")).toBe("/x/devflow/n");
    expect(stateDir({ HOME: "/h" }, "/p", "n")).toBe("/h/.local/state/devflow/n");
  });
});

describe("a command's context", () => {
  it("reads the key only when clientOptions is called", () => {
    const ctx = context(project(), { HOME: temp() });
    expect(ctx.config.name).toBe("acme-app");
    expect(thrown(() => ctx.clientOptions()).message).toContain("no Linear key");
  });

  it("gives the key, the address and the limits", () => {
    const ctx = context(project({ ...minimal(), limits: { maxWaitSec: 3 } }), { HOME: home() });
    expect(ctx.clientOptions()).toEqual({
      key: KEY,
      url: "https://api.linear.app/graphql",
      timeoutMs: 20000,
      maxWaitSec: 3,
    });
  });

  it("gives a UUID version 4 as a new id", () => {
    expect(context().newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab]/);
  });

  it("refuses a state folder inside the project", () => {
    const root = project();
    const ctx = context(root, { HOME: temp(), DEVFLOW_STATE_DIR: join(root, "state") });
    expect(thrown(() => ctx.state).message).toBe("the state folder must be outside the project");
  });
});
