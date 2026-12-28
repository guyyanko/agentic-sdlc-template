// A key that lies across the cut of a clipped text: nothing of it may be left, because a key cut
// short is no longer known by its shape.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createClient, oneLine } from "../../../../scripts/devflow/linear/client.ts";
import { createIds, type Ids, type JsonStore } from "../../../../scripts/devflow/linear/ids.ts";
import { acmeWorld, type FakeLinear, startFakeLinear, uid, type World } from "../fake/index.ts";

/** Joined here so that no scanner takes it for a real key. */
const SHAPED = ["lin", "api", "Q".repeat(40)].join("_");
const PLAIN = "test-key-not-real";
/** Any piece of either key: its first letters, or its body. */
const PIECE = /lin|Q|tes/;
/** Puts the start of a key at every place from well before the cut to just at it. */
const places = (cut: number) => Array.from({ length: 24 }, (_, i) => cut - 22 + i);
const across = (before: number, key: string) => `${"n".repeat(before)} ${key}`;

const closers: (() => unknown)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const memory = (): JsonStore => {
  const texts = new Map<string, string>();
  return {
    read: <T>(name: string) => JSON.parse(texts.get(name) ?? "null") as T | null,
    write: (name, value) => void texts.set(name, JSON.stringify(value)),
  };
};

async function ids(world: World): Promise<Ids> {
  const fake: FakeLinear = await startFakeLinear(world);
  closers.push(() => fake.close());
  const client = createClient({ key: PLAIN, url: fake.url, timeoutMs: 5000, maxWaitSec: 0 });
  return createIds(client, memory(), "ACME");
}

const message = async (failing: Promise<unknown>) =>
  failing.then(
    () => {
      throw new Error("it did not fail");
    },
    (e: Error) => e.message,
  );

type Kind = "state" | "label" | "project";

/** A world in which one state, label or project has this name, and the way to ask for it. */
function named(kind: Kind, name: string) {
  const world = acmeWorld();
  if (kind === "state") {
    const teamId = uid(1, 1);
    world.states.push({ id: uid(3, 61), teamId, name, type: "unstarted", position: 9 });
  } else if (kind === "label") {
    const [template] = world.labels;
    const web = world.labels.find((l) => l.name === "web") ?? template;
    world.labels.push({ ...(web as World["labels"][number]), id: uid(4, 61), name });
  } else {
    const [template] = world.projects;
    world.projects.push({ ...(template as World["projects"][number]), id: uid(6, 61), name });
  }
  const ask = (on: Ids, wanted: string) =>
    kind === "state"
      ? on.state(wanted)
      : kind === "label"
        ? on.labels([wanted])
        : on.project(wanted);
  return { world, ask };
}

describe("a key that lies across the cut of a close name", () => {
  it.each(["state", "label", "project"] as const)(
    "leaves no piece of itself in the message about a %s",
    async (kind) => {
      let masked = 0;
      for (const before of places(60)) {
        const name = across(before, SHAPED);
        const { world, ask } = named(kind, name);
        // One letter short of the name, so that it is the closest one.
        const said = await message(ask(await ids(world), name.slice(0, -1)));
        expect(said).toContain("close names: ");
        expect(said, `${before}`).not.toMatch(PIECE);
        if (said.includes("[key]")) masked += 1;
      }
      // The key really was in reach of the cut.
      expect(masked).toBeGreaterThan(0);
    },
  );
});

/** A server whose every answer is a refusal in these words. */
async function refusing(words: string): Promise<string> {
  const server = createServer((_req, res) => {
    res.writeHead(200);
    res.end(JSON.stringify({ errors: [{ message: words }] }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
}

describe("a key that lies across the cut of Linear's error text", () => {
  it.each([
    ["shaped like a key, not the one in use", SHAPED, PLAIN],
    ["the one in use, shaped like a key", SHAPED, SHAPED],
    ["the one in use, of no known shape", PLAIN, PLAIN],
  ])("leaves no piece of itself when it is %s", async (_name, inText, inUse) => {
    for (const before of places(160)) {
      const url = await refusing(across(before, inText));
      const client = createClient({ key: inUse, url, timeoutMs: 5000, maxWaitSec: 0 });
      const said = await message(client.query("query Q { viewer { id } }"));
      expect(said).toContain("Linear refused: nnn");
      expect(said, `${before}`).not.toMatch(PIECE);
    }
  });
});

describe("oneLine", () => {
  const split = (key: string) => `${key.slice(0, 6)}\u200b${key.slice(6)}`;

  it.each([
    ["a text shaped like a key", SHAPED, ""],
    ["the one in use", PLAIN, PLAIN],
  ])("takes out %s with a hidden character inside before it cuts", (_name, key, inUse) => {
    for (const before of places(60)) {
      const line = oneLine(across(before, split(key)), 60, inUse);
      expect(line, `${before}`).not.toMatch(PIECE);
      expect(Array.from(line).length).toBeLessThanOrEqual(60);
    }
  });

  it.each([
    ["an escape byte right before the one in use", `\x1b${PLAIN}`, PLAIN],
    ["a line end inside a shaped one", `${SHAPED.slice(0, 12)}\n${SHAPED.slice(12)}`, ""],
    ["a tab inside the one in use", `${PLAIN.slice(0, 6)}\t${PLAIN.slice(6)}`, PLAIN],
  ])("takes out %s before it cleans", (_name, key, inUse) => {
    const line = oneLine(`found ${key} here`, 60, inUse);
    // After an escape byte, cleaning reads the "[k" of the mark as part of a code.
    expect(line).toBe(key.startsWith("\x1b") ? "found  ey] here" : "found [key] here");
  });

  it("is measured by a search that finds a key cut short", () => {
    expect(across(3, SHAPED).slice(0, 8)).toMatch(PIECE);
    expect(across(3, PLAIN).slice(0, 8)).toMatch(PIECE);
  });
});
