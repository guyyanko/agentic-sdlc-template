import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "../../../../scripts/devflow/linear/client.ts";
import { createIds, type Ids, type JsonStore } from "../../../../scripts/devflow/linear/ids.ts";
import { acmeWorld, type FakeLinear, startFakeLinear, uid, type World } from "../fake/index.ts";

const KEY = "test-key-not-real";

const fakes: FakeLinear[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

/** A JSON store in memory that keeps every text ever written to it. */
function memory(): JsonStore & { texts: Map<string, string>; written: string[] } {
  const texts = new Map<string, string>();
  const written: string[] = [];
  return {
    texts,
    written,
    read<T>(name: string): T | null {
      const text = texts.get(name);
      return text === undefined ? null : (JSON.parse(text) as T);
    },
    write(name, value) {
      const text = JSON.stringify(value);
      texts.set(name, text);
      written.push(text);
    },
  };
}

async function setup(world: World = acmeWorld(), store = memory()) {
  const fake = await startFakeLinear(world);
  fakes.push(fake);
  const client = createClient({ key: KEY, url: fake.url, timeoutMs: 5000, maxWaitSec: 0 });
  const ids = createIds(client, store, "ACME");
  /** The operations asked for since the last call. */
  const asked = () => fake.requests.splice(0).map((r) => r.operation);
  return { fake, world, store, ids, asked };
}

const label = (w: World, name: string) =>
  w.labels.find((l) => l.name === name) as World["labels"][number];
const addLabel = (
  w: World,
  change: Partial<World["labels"][number]> & { id: string; name: string },
) => w.labels.push({ ...(label(w, "web") as World["labels"][number]), ...change });

const warm = async (ids: Ids) => {
  await ids.team();
  await ids.state("Todo");
  await ids.labels(["web"]);
  await ids.projectStatus("started");
};

describe("remembered names", () => {
  it("cause no request the second time, also in a new process", async () => {
    const { ids, asked, store, fake } = await setup();
    await warm(ids);
    await ids.workspace();
    expect(asked().length).toBeGreaterThan(0);

    const client = createClient({ key: KEY, url: fake.url, timeoutMs: 5000, maxWaitSec: 0 });
    const again = createIds(client, store, "ACME");
    expect(await again.team()).toBe(uid(1, 1));
    expect(await again.workspace()).toEqual({ id: uid(0, 1), urlKey: "acme" });
    expect(await again.state("Todo")).toBe(uid(3, 2));
    expect(await again.state("in progress")).toBe(uid(3, 3));
    expect((await again.labels(["web", "db"])).get("db")).toBe(uid(4, 11));
    expect(await again.projectStatus("started")).toBe(uid(5, 3));
    // Only the workspace is asked for again: it is never answered from the cache.
    expect(asked()).toEqual(["IdsOrganization"]);
  });

  it("are kept in the file ids under the team key, without the key", async () => {
    const { ids, store } = await setup();
    await warm(ids);
    expect([...store.texts.keys()]).toEqual(["ids"]);
    expect(Object.keys(store.read<object>("ids") as object)).toEqual(["ACME"]);
    expect(store.written.join("\n")).not.toContain(KEY);
    expect(inspect(ids, { depth: null, showHidden: true })).not.toContain(KEY);
  });

  it("a missing name causes one fresh read and is then found", async () => {
    const { ids, world, asked } = await setup();
    await ids.labels(["web"]);
    addLabel(world, { id: uid(4, 90), name: "api" });
    asked();
    expect((await ids.labels(["api", "web"])).get("api")).toBe(uid(4, 90));
    expect(asked()).toEqual(["IdsLabels"]);
  });

  it("a name that is nowhere causes one fresh read and lists at most 5 close names", async () => {
    const { ids, asked } = await setup();
    await ids.state("Todo");
    asked();
    const failed = ids.state("Tod");
    await expect(failed).rejects.toMatchObject({ name: "LinearError", kind: "rejected" });
    await expect(failed).rejects.toThrow(/^no state "Tod"; close names: "Todo", /);
    const message = await failed.catch((e: Error) => e.message);
    expect((message as string).split("close names: ")[1]?.split(", ")).toHaveLength(5);
    expect(asked()).toEqual(["IdsStates"]);
  });

  it("are forgotten by forget()", async () => {
    const { ids, asked } = await setup();
    await ids.state("Todo");
    ids.forget();
    asked();
    await ids.state("Todo");
    expect(asked()).toEqual(["IdsStates"]);
  });
});

describe("another workspace", () => {
  const move = (w: World) => {
    w.workspace = { ...w.workspace, id: uid(0, 2) };
    label(w, "web").id = uid(4, 91);
  };

  it("drops the cache when the viewer is read", async () => {
    const { ids, world, asked } = await setup();
    await warm(ids);
    move(world);
    await ids.viewer();
    asked();
    expect((await ids.labels(["web"])).get("web")).toBe(uid(4, 91));
    expect(ids.rememberedWorkspace()).toEqual({ id: uid(0, 2), urlKey: "acme" });
    expect(asked()).toEqual(["IdsLabels"]);
  });

  it("drops the cache when any fresh read shows it", async () => {
    const { ids, world, asked } = await setup();
    await warm(ids);
    move(world);
    await expect(ids.state("Nope")).rejects.toThrow('no state "Nope"');
    asked();
    expect((await ids.labels(["web"])).get("web")).toBe(uid(4, 91));
    expect(asked()).toEqual(["IdsLabels"]);
  });

  it("keeps the cache when the workspace is the same", async () => {
    const { ids, asked } = await setup();
    await warm(ids);
    await ids.viewer();
    asked();
    await warm(ids);
    expect(asked()).toEqual([]);
  });
});

describe("the workspace", () => {
  const named = async (name: string) => {
    const s = await setup();
    const client = createClient({ key: KEY, url: s.fake.url, timeoutMs: 5000, maxWaitSec: 0 });
    return { ...s, ids: createIds(client, s.store, "ACME", name) };
  };

  it("is asked once for one object", async () => {
    const { ids, asked } = await setup();
    await ids.workspace();
    await ids.workspace();
    expect(asked()).toEqual(["IdsOrganization"]);
  });

  it("keeps its failure for the whole object", async () => {
    const { ids, asked, fake } = await setup();
    fake.fail({ kind: "http_500" });
    await expect(ids.workspace()).rejects.toMatchObject({ kind: "uncertain" });
    await expect(ids.workspace()).rejects.toMatchObject({ kind: "uncertain" });
    expect(asked()).toEqual(["IdsOrganization"]);
  });

  it("is remembered when it has the name of the settings, and not when it has another", async () => {
    const right = await named("acme");
    await right.ids.workspace();
    expect(right.ids.rememberedWorkspace()).toEqual({ id: uid(0, 1), urlKey: "acme" });
    const wrong = await named("elsewhere");
    expect(await wrong.ids.workspace()).toEqual({ id: uid(0, 1), urlKey: "acme" });
    await wrong.ids.team();
    await wrong.ids.state("Todo");
    expect(wrong.ids.rememberedWorkspace()).toBeNull();
    expect([...wrong.store.texts.keys()]).toEqual([]);
  });
});

describe("the viewer", () => {
  it("is always read live", async () => {
    const { ids, asked } = await setup();
    expect(await ids.viewer()).toEqual({ id: uid(2, 1), displayName: "ada" });
    await ids.viewer();
    expect(asked()).toEqual(["IdsViewer", "IdsViewer"]);
  });
});

describe("labels", () => {
  const grouped = () => {
    const world = acmeWorld();
    addLabel(world, { id: uid(4, 50), name: "Platform", isGroup: true });
    addLabel(world, { id: uid(4, 51), name: "Product", isGroup: true });
    addLabel(world, { id: uid(4, 52), name: "ui", parentId: uid(4, 50) });
    addLabel(world, { id: uid(4, 53), name: "ui", parentId: uid(4, 51) });
    return world;
  };

  it("of one name in different groups are refused, and Group/Name picks one", async () => {
    const { ids } = await setup(grouped());
    await expect(ids.labels(["ui"])).rejects.toThrow(
      'label "ui" is there 2 times: "Platform/ui", "Product/ui"',
    );
    const found = await ids.labels(["Platform/ui", "product/UI"]);
    expect([...found]).toEqual([
      ["Platform/ui", uid(4, 52)],
      ["product/UI", uid(4, 53)],
    ]);
  });

  it("of a team win over the workspace's of the same name", async () => {
    const world = acmeWorld();
    addLabel(world, { id: uid(4, 60), name: "web", teamId: null });
    addLabel(world, { id: uid(4, 61), name: "shared", teamId: null });
    world.labels.reverse();
    const { ids } = await setup(world);
    const found = await ids.labels(["web", "shared"]);
    expect(found.get("web")).toBe(uid(4, 10));
    expect(found.get("shared")).toBe(uid(4, 61));
  });

  it("of another team, retired ones and groups are never picked", async () => {
    const world = grouped();
    world.teams.push({ id: uid(1, 2), key: "OTHER", name: "Other" });
    addLabel(world, { id: uid(4, 62), name: "theirs", teamId: uid(1, 2) });
    addLabel(world, { id: uid(4, 63), name: "old", retiredById: uid(2, 1) });
    const { ids } = await setup(world);
    await expect(ids.labels(["theirs"])).rejects.toThrow('no label "theirs"');
    await expect(ids.labels(["old"])).rejects.toThrow('no label "old"');
    await expect(ids.labels(["Platform"])).rejects.toThrow('no label "Platform"');
  });

  it("that are missing are all named in one refusal", async () => {
    const { ids } = await setup();
    await expect(ids.labels(["nope", "web", "nada"])).rejects.toThrow(
      /no label "nope".*no label "nada"/,
    );
  });

  it("ask nothing when none are wanted", async () => {
    const { ids, asked } = await setup();
    expect(await ids.labels([])).toEqual(new Map());
    expect(asked()).toEqual([]);
  });

  it("are read over several pages", async () => {
    const world = acmeWorld();
    for (let n = 0; n < 300; n++) addLabel(world, { id: uid(40, n), name: `extra-${n}` });
    const { ids, asked } = await setup(world);
    expect((await ids.labels(["extra-299"])).get("extra-299")).toBe(uid(40, 299));
    expect(asked()).toEqual(["IdsLabels", "IdsLabels"]);
  });
});

describe("the team and the project statuses", () => {
  it("an unknown team key is refused with close keys", async () => {
    const { fake } = await setup();
    const client = createClient({ key: KEY, url: fake.url, timeoutMs: 5000, maxWaitSec: 0 });
    await expect(createIds(client, memory(), "ACMA").team()).rejects.toThrow(
      'no team with the key "ACMA"; close names: "ACME"',
    );
  });

  it("the first status of a type in Linear's order is used", async () => {
    const world = acmeWorld();
    world.projectStatuses.unshift({ id: uid(5, 9), name: "Later", type: "started", position: 9 });
    const { ids } = await setup(world);
    expect(await ids.projectStatus("started")).toBe(uid(5, 3));
  });

  it("a type with no status is refused", async () => {
    const world = acmeWorld();
    world.projectStatuses = world.projectStatuses.filter((s) => s.type !== "planned");
    const { ids } = await setup(world);
    await expect(ids.projectStatus("planned")).rejects.toThrow(
      'no project status of the type "planned"',
    );
  });
});

describe("projects and milestones", () => {
  it("are read live every time", async () => {
    const { ids, world, asked } = await setup();
    const harbor = await ids.project("harbor");
    expect(harbor).toBe(uid(6, 1));
    expect(await ids.milestone(harbor, "M1")).toBe(uid(7, 2));
    (world.projects[0] as World["projects"][number]).name = "Dock";
    await expect(ids.project("Harbor")).rejects.toThrow('no project "Harbor"');
    expect(await ids.project("Dock")).toBe(uid(6, 1));
    expect(asked()).toEqual(["IdsProjects", "IdsMilestones", "IdsProjects", "IdsProjects"]);
  });

  it("a project found twice is refused", async () => {
    const world = acmeWorld();
    (world.projects[1] as World["projects"][number]).name = "harbor";
    const { ids } = await setup(world);
    await expect(ids.project("Harbor")).rejects.toThrow('project "Harbor" is there 2 times');
  });

  it("come from the cache when Linear cannot be reached", async () => {
    const { ids, fake } = await setup();
    const harbor = await ids.project("Harbor");
    await ids.milestone(harbor, "M2");
    await fake.close();
    expect(await ids.project("Harbor")).toBe(harbor);
    expect(await ids.milestone(harbor, "M2")).toBe(uid(7, 3));
    await expect(ids.project("Unknown")).rejects.toMatchObject({ kind: "unreachable" });
    await expect(ids.milestone(uid(6, 2), "M2")).rejects.toMatchObject({ kind: "unreachable" });
  });

  it("stay remembered for one project when another project's milestones are read", async () => {
    const world = acmeWorld();
    const like = world.milestones[0] as World["milestones"][number];
    world.milestones.push({ ...like, id: uid(7, 9), projectId: uid(6, 2), name: "L1" });
    const { ids, fake } = await setup(world);
    await ids.milestone(uid(6, 1), "M1");
    await ids.milestone(uid(6, 2), "L1");
    await fake.close();
    expect(await ids.milestone(uid(6, 1), "M1")).toBe(uid(7, 2));
    expect(await ids.milestone(uid(6, 2), "L1")).toBe(uid(7, 9));
  });

  it("come from the cache when Linear's answer is uncertain", async () => {
    const { ids, fake } = await setup();
    await ids.project("Harbor");
    fake.fail({ kind: "http_500" });
    expect(await ids.project("Harbor")).toBe(uid(6, 1));
  });

  it("do not come from the cache when Linear refuses", async () => {
    const { ids, fake } = await setup();
    await ids.project("Harbor");
    fake.fail({ kind: "forbidden" });
    await expect(ids.project("Harbor")).rejects.toMatchObject({ kind: "forbidden" });
    fake.fail({ kind: "rate_limit", retryAfterSec: 60 });
    await expect(ids.project("Harbor")).rejects.toMatchObject({ kind: "rate_limited" });
  });
});
