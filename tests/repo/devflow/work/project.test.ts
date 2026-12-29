import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACME_CONFIG, uid } from "../fake/index.ts";
import { KEY, type Rig, SHAPED } from "../write/helpers.ts";
import { asked, intercept, list, queue, refusedConnection, rejected, withRig } from "./helpers.ts";

const rigged = withRig();
const CREATED = 'created, not started; "linear next" looks at it only after "linear project start"';

const HARBOR = uid(6, 1);
const COMPLETED = uid(5, 4);
const project = (t: Rig, ...args: string[]) => t.run("project", ...args);
const named = (t: Rig, name: string) => t.world.projects.filter((p) => p.name === name);
const finishAll = (t: Rig) => {
  for (const issue of t.world.issues) issue.stateId = uid(3, 5);
};
const ids = (t: Rig) => t.state<Record<string, unknown>>("ids").ACME;

describe("project create", () => {
  it("creates a project of the settings' team, with the file as its text", async () => {
    const t = rigged();
    t.file("body.md", "What it is\n");
    const r = await project(t, "create", "Reef", "--body", "body.md");
    expect(r.out).toBe(`OK "Reef" ${CREATED}\n`);
    expect(named(t, "Reef")).toMatchObject([{ teamIds: [uid(1, 1)], content: "What it is\n" }]);
  });

  it.each(["Harbor", "harbor"])("refuses the name %s, which is there", async (name) => {
    const t = rigged();
    const r = await project(t, "create", name);
    expect(r.out).toBe(`REFUSED there is a project "${name}" already\n`);
    expect(asked(t, "WorkProjectCreate")).toEqual([]);
  });

  it("leaves one project when the answer is lost", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkProjectCreate", kind: "timeout_after" });
    expect((await project(t, "create", "Reef")).out).toBe(`OK "Reef" ${CREATED}\n`);
    expect(named(t, "Reef")).toHaveLength(1);
    expect(asked(t, "WorkProjectCreate")).toHaveLength(1);
  });

  it("rejects a kept project when the name is taken by then", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkProjectCreate", kind: "http_500", times: 2 });
    expect((await project(t, "create", "Reef")).out).toMatch(/^OK "Reef" queued/);
    const [harbor] = t.world.projects;
    if (harbor) t.world.projects.push({ ...harbor, id: uid(6, 3), name: "Reef" });
    const next = await list(t, "project", "milestones", "Harbor");
    expect(next.err).toContain("a project of this name is there already");
    expect(named(t, "Reef")).toHaveLength(1);
    expect(rejected(t)).toMatchObject([{ op: "projectCreate" }]);
  });

  it("forgets the remembered team when Linear refuses the project", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkProjectCreate", kind: "graphql_error" });
    const r = await project(t, "create", "Reef");
    expect(r.out).toMatch(/^FAILED Linear refused/);
    expect(ids(t)).toBeUndefined();
    expect(queue(t)).toEqual([]);
  });

  it("says when this key may not do that", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkProjectCreate", kind: "forbidden" });
    const r = await project(t, "create", "Reef");
    expect(r.out).toBe("FAILED this key may not do that: You do not have permission\n");
    expect(queue(t)).toEqual([]);
  });

  it("changes and queues nothing when Linear is down before it can look", async () => {
    const t = rigged();
    const r = await t.away("project", "create", "Reef");
    expect(r.out).toMatch(/^FAILED nothing was queued or changed: /);
    expect(queue(t)).toEqual([]);
  });
});

describe("project update", () => {
  it.each([
    [[], "", "onTrack"],
    [["--health", "atRisk"], " (atRisk)", "atRisk"],
  ])("posts the file as a status update with %j", async (option, said, health) => {
    const t = rigged();
    t.file("status.md", "Going well\n");
    const r = await project(t, "update", "Harbor", "status.md", ...option);
    expect(r.out).toBe(`OK "Harbor" status update posted${said}\n`);
    expect(t.world.projectUpdates).toMatchObject([
      { projectId: HARBOR, body: "Going well\n", health },
    ]);
  });

  it("leaves one status update when the answer is lost", async () => {
    const t = rigged();
    t.file("status.md", "Going well\n");
    t.fake.fail({ operation: "WorkProjectUpdateCreate", kind: "timeout_after" });
    expect((await project(t, "update", "Harbor", "status.md")).code).toBe(0);
    expect(t.world.projectUpdates).toHaveLength(1);
    expect(asked(t, "WorkProjectUpdateCreate")).toHaveLength(1);
  });

  it("is kept while Linear is away and sent once later", async () => {
    const t = rigged();
    t.file("status.md", "Going well\n");
    await project(t, "update", "Harbor", "status.md");
    const r = await t.away("project", "update", "Harbor", "status.md");
    expect(r.out).toMatch(/^OK "Harbor" queued: Linear cannot be reached/);
    await list(t, "project", "milestones", "Harbor");
    expect(t.world.projectUpdates).toHaveLength(2);
    expect(queue(t)).toEqual([]);
  });
});

describe("project milestones", () => {
  it("lists them in their manual order with status and target date", async () => {
    const t = rigged();
    const m2 = t.world.milestones.find((m) => m.name === "M2");
    if (m2) m2.targetDate = "2026-03-31";
    t.world.milestones.push({
      id: uid(7, 4),
      projectId: HARBOR,
      name: "M3",
      description: null,
      sortOrder: 40,
      targetDate: null,
      createdAt: "2026-01-04T09:00:00.000Z",
      updatedAt: "2026-01-04T09:00:00.000Z",
      archivedAt: null,
    });
    const r = await list(t, "project", "milestones", "Harbor");
    expect(r.lines).toEqual([
      'milestone "M0": done, no target date',
      'milestone "M1": 6 of 6 open, no target date',
      'milestone "M2": 1 of 1 open, target 2026-03-31',
      'milestone "M3": no issues, no target date',
    ]);
  });

  it("caps the list, and keeps each name on one line of its own", async () => {
    const t = rigged();
    const config = { ...ACME_CONFIG, limits: { listItems: 2 } };
    writeFileSync(join(t.cwd, "devflow.config.json"), JSON.stringify(config));
    const m0 = t.world.milestones.find((m) => m.name === "M0");
    if (m0) m0.name = `OK ACME-1 claimed\n${"x".repeat(300)}`;
    const r = await list(t, "project", "milestones", "Harbor");
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toMatch(/^milestone "OK ACME-1 claimed x+…": done/);
    expect(r.lines[2]).toBe("… and 1 more");
    for (const line of r.lines) expect(Array.from(line).length).toBeLessThanOrEqual(200);
  });

  it("says when there are none", async () => {
    const t = rigged();
    const r = await project(t, "milestones", "Lagoon");
    expect(r.out).toBe('OK "Lagoon" has no milestones\n');
  });
});

describe("project milestone", () => {
  it("adds a milestone at the end, with its date", async () => {
    const t = rigged();
    const r = await project(t, "milestone", "Harbor", "M3", "--date", "2026-03-31");
    expect(r.out).toBe('OK "Harbor" milestone "M3" added (2026-03-31)\n');
    expect(t.world.milestones.at(-1)).toMatchObject({
      name: "M3",
      projectId: HARBOR,
      targetDate: "2026-03-31",
      sortOrder: 31,
    });
  });

  it("refuses a title that the project has", async () => {
    const t = rigged();
    const r = await project(t, "milestone", "Harbor", "m1");
    expect(r.out).toBe('REFUSED "Harbor" has a milestone "m1" already\n');
    expect(asked(t, "WorkMilestoneCreate")).toEqual([]);
  });

  it("leaves one milestone when the answer is lost", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkMilestoneCreate", kind: "timeout_after" });
    expect((await project(t, "milestone", "Harbor", "M3")).code).toBe(0);
    expect(t.world.milestones.filter((m) => m.name === "M3")).toHaveLength(1);
  });

  it("rejects a kept milestone when the title is taken by then", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkMilestoneCreate", kind: "http_500", times: 2 });
    expect((await project(t, "milestone", "Harbor", "M3")).out).toMatch(/queued/);
    const [first] = t.world.milestones;
    if (first) t.world.milestones.push({ ...first, id: uid(7, 9), name: "M3" });
    const next = await list(t, "project", "milestones", "Harbor");
    expect(next.err).toContain("a milestone of this name is there already");
    expect(t.world.milestones.filter((m) => m.name === "M3")).toHaveLength(1);
  });

  it.each(["2026-02-30", "31.03.2026", "2026-3-1"])("takes no date %s", async (date) => {
    const t = rigged();
    const r = await project(t, "milestone", "Harbor", "M3", "--date", date);
    expect(r.code).toBe(2);
    expect(t.fake.requests).toEqual([]);
  });
});

describe("project complete", () => {
  it("is refused while unfinished issues remain, with their number", async () => {
    const t = rigged();
    finishAll(t);
    t.issue(14).stateId = uid(3, 2);
    const one = await project(t, "complete", "Harbor");
    expect(one.out).toBe('REFUSED "Harbor" still has 1 unfinished issue; not completed\n');
    t.issue(15).stateId = uid(3, 3);
    const two = await project(t, "complete", "Harbor");
    expect(two.out).toBe('REFUSED "Harbor" still has 2 unfinished issues; not completed\n');
    expect(asked(t, "WorkProjectUpdate")).toEqual([]);
  });

  it("completes a project whose issues are done or canceled", async () => {
    const t = rigged();
    finishAll(t);
    t.issue(14).stateId = uid(3, 6);
    const r = await project(t, "complete", "Harbor");
    expect(r.out).toBe('OK "Harbor" completed\n');
    expect(named(t, "Harbor")[0]?.statusId).toBe(COMPLETED);
  });

  // A lost answer is followed by one look, never by a second send.
  const NOT_COMPLETED =
    'FAILED "Harbor" is not completed in Linear, and the change is not sent again; look at the project before you run the command again\n';

  it.each(["timeout_after", "drop_after"] as const)(
    "is OK after %s, where it arrived, with 1 request",
    async (kind) => {
      const t = rigged();
      finishAll(t);
      t.fake.fail({ operation: "WorkProjectUpdate", kind });
      expect((await project(t, "complete", "Harbor")).out).toBe('OK "Harbor" completed\n');
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
      expect(named(t, "Harbor")[0]?.statusId).toBe(COMPLETED);
    },
  );

  it.each(["timeout_before", "http_500"] as const)(
    "fails after %s, where it did not arrive, and is not sent again",
    async (kind) => {
      const t = rigged();
      finishAll(t);
      t.fake.fail({ operation: "WorkProjectUpdate", kind });
      const r = await project(t, "complete", "Harbor");
      expect(r.out).toBe(NOT_COMPLETED);
      expect(r.code).toBe(1);
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
      expect(named(t, "Harbor")[0]?.statusId).not.toBe(COMPLETED);
      expect(queue(t)).toEqual([]);
    },
  );

  it.each(["drop_after", "timeout_after", "http_500", "timeout_before"] as const)(
    "keeps a status that a person set after the send, when the answer was lost: %s",
    async (kind) => {
      const t = rigged();
      finishAll(t);
      const theirs = uid(5, 1);
      expect(named(t, "Harbor")[0]?.statusId).not.toBe(theirs);
      // Set after the send and before the look that follows it.
      t.fake.before("WorkProjectStatusOf", () => {
        Object.assign(named(t, "Harbor")[0] ?? {}, { statusId: theirs });
      });
      t.fake.fail({ operation: "WorkProjectUpdate", kind });
      expect((await project(t, "complete", "Harbor")).out).toBe(NOT_COMPLETED);
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
      expect(named(t, "Harbor")[0]?.statusId).toBe(theirs);
    },
  );

  const reopen = (t: Rig) => void Object.assign(t.issue(14), { stateId: uid(3, 2) });
  const STILL_OPEN = 'REFUSED "Harbor" still has 1 unfinished issue; not completed\n';

  it("is not sent a second time after too many requests", async () => {
    const t = rigged();
    finishAll(t);
    t.fake.before("WorkProjectUpdate", () => reopen(t));
    t.fake.fail({ operation: "WorkProjectUpdate", kind: "rate_limit", retryAfterSec: 1 });
    const r = await project(t, "complete", "Harbor");
    expect(r.out).toMatch(/^FAILED Linear says there were too many requests; nothing was changed/);
    expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
    expect(named(t, "Harbor")[0]?.statusId).not.toBe(COMPLETED);
  }, 30_000);

  it("looks for unfinished issues again right before it sends", async () => {
    const t = rigged();
    finishAll(t);
    // Reopened after the command's own look, while the statuses are read.
    t.fake.before("IdsProjectStatuses", () => reopen(t));
    expect((await project(t, "complete", "Harbor")).out).toBe(STILL_OPEN);
    expect(asked(t, "WorkProjectUpdate")).toEqual([]);
  });

  const UNKNOWN =
    'it is not known whether "Harbor" was completed; look at the project in Linear before you run the command again';

  it("says when it is not known, and queues nothing", async () => {
    const t = rigged();
    finishAll(t);
    t.fake.before("WorkProjectUpdate", () =>
      t.fake.fail({ operation: "WorkProjectStatusOf", kind: "http_500" }),
    );
    t.fake.fail({ operation: "WorkProjectUpdate", kind: "http_500" });
    const r = await project(t, "complete", "Harbor");
    expect(r.out).toBe(`FAILED ${UNKNOWN}\n`);
    expect(queue(t)).toEqual([]);
  });

  it.each(["forbidden", "graphql_error"] as const)(
    "says it is not known when the answer was lost and the look is refused (%s)",
    async (look) => {
      const t = rigged();
      finishAll(t);
      t.fake.before("WorkProjectUpdate", () =>
        t.fake.fail({ operation: "WorkProjectStatusOf", kind: look }),
      );
      t.fake.fail({ operation: "WorkProjectUpdate", kind: "drop_after" });
      const r = await project(t, "complete", "Harbor");
      expect([r.code, r.out]).toEqual([1, `FAILED ${UNKNOWN}\n`]);
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
    },
  );

  it.each([
    ["forbidden", "FAILED this key may not do that: You do not have permission\n", true],
    ["graphql_error", "FAILED Linear refused: The fake was told to refuse this\n", false],
  ] as const)("passes on %s", async (kind, out, remembered) => {
    const t = rigged();
    finishAll(t);
    t.fake.fail({ operation: "WorkProjectUpdate", kind });
    expect((await project(t, "complete", "Harbor")).out).toBe(out);
    expect(ids(t) !== undefined).toBe(remembered);
    expect(queue(t)).toEqual([]);
  });

  it("is not done while older changes wait", async () => {
    const t = rigged();
    finishAll(t);
    t.file("status.md", "Going well\n");
    t.fake.fail({ operation: "WorkProjectUpdateCreate", kind: "http_500", times: 9 });
    t.fake.fail({ operation: "WorkFindProjectUpdate", kind: "http_500", times: 9 });
    await project(t, "update", "Harbor", "status.md");
    const r = await project(t, "complete", "Harbor");
    expect(r.out).toBe("FAILED older changes are still waiting to be sent; nothing was changed\n");
    expect(asked(t, "WorkProjectUpdate")).toEqual([]);
  });

  it("changes and queues nothing when Linear goes away at the last step", async () => {
    const t = rigged();
    finishAll(t);
    intercept("WorkProjectUpdate", refusedConnection);
    const r = await project(t, "complete", "Harbor");
    expect(r.out).toBe(
      "FAILED nothing was queued or changed: Linear cannot be reached (ECONNREFUSED)\n",
    );
    expect(queue(t)).toEqual([]);
  });

  it("changes and queues nothing when Linear is down", async () => {
    const t = rigged();
    const r = await t.away("project", "complete", "Harbor");
    expect(r.out).toMatch(/^FAILED nothing was queued or changed: /);
    expect(queue(t)).toEqual([]);
  });
});

describe("project start", () => {
  const BACKLOG = uid(5, 1);
  const PLANNED = uid(5, 2);
  const STARTED = uid(5, 3);
  const CANCELED = uid(5, 5);
  const PAUSED = uid(5, 6);
  const REVIEW = uid(5, 7);
  const statusOf = (t: Rig) => named(t, "Lagoon")[0]?.statusId;
  const set = (t: Rig, statusId: string) =>
    void Object.assign(named(t, "Lagoon")[0] ?? {}, { statusId });
  const start = (t: Rig) => project(t, "start", "Lagoon");
  const addStatus = (t: Rig, id: string, name: string, type: string, position: number) =>
    void t.world.projectStatuses.push({ id, name, type, position });
  const STARTED_NOW = 'OK "Lagoon" started\n';
  const ALREADY = 'OK "Lagoon" is started already\n';

  it.each([
    ["Backlog", BACKLOG],
    ["Planned", PLANNED],
    ["a paused status", PAUSED],
  ])("starts a project from %s", async (_name, from) => {
    const t = rigged();
    addStatus(t, PAUSED, "Paused", "paused", 9);
    set(t, from);
    expect((await start(t)).out).toBe(STARTED_NOW);
    expect(statusOf(t)).toBe(STARTED);
    expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
  });

  it("takes the first status of the type started, in Linear's order", async () => {
    const t = rigged();
    addStatus(t, REVIEW, "Review", "started", -1);
    expect((await start(t)).out).toBe(STARTED_NOW);
    expect(statusOf(t)).toBe(REVIEW);
  });

  it.each([
    ["In Progress", STARTED],
    ["another status of that type", REVIEW],
  ])("sends nothing for a project that is started already: %s", async (_name, from) => {
    const t = rigged();
    addStatus(t, REVIEW, "Review", "started", 9);
    set(t, from);
    const r = await start(t);
    expect([r.code, r.out]).toEqual([0, ALREADY]);
    // Decided by the first look: no status is read to set it.
    expect(asked(t, "IdsProjectStatuses")).toEqual([]);
    expect(asked(t, "WorkProjectUpdate")).toEqual([]);
    expect(statusOf(t)).toBe(from);
  });

  it.each([
    ["completed", COMPLETED],
    ["canceled", CANCELED],
  ])("refuses a project that is %s, and sends nothing", async (word, from) => {
    const t = rigged();
    set(t, from);
    const r = await start(t);
    expect([r.code, r.out]).toEqual([
      1,
      `REFUSED "Lagoon" is ${word}; a finished project is not started again\n`,
    ]);
    expect(asked(t, "IdsProjectStatuses")).toEqual([]);
    expect(asked(t, "WorkProjectUpdate")).toEqual([]);
    expect(statusOf(t)).toBe(from);
  });

  it.each([
    [
      "completed",
      COMPLETED,
      'REFUSED "Lagoon" is completed; a finished project is not started again\n',
    ],
    [
      "canceled",
      CANCELED,
      'REFUSED "Lagoon" is canceled; a finished project is not started again\n',
    ],
    ["started", STARTED, ALREADY],
  ])(
    "looks again before it sends: a project that a person set to %s meanwhile",
    async (_name, theirs, out) => {
      const t = rigged();
      // Set after the command's own look, while the statuses are read.
      t.fake.before("IdsProjectStatuses", () => set(t, theirs));
      expect((await start(t)).out).toBe(out);
      expect(asked(t, "WorkProjectUpdate")).toEqual([]);
      expect(statusOf(t)).toBe(theirs);
    },
  );

  it.each(["timeout_after", "drop_after"] as const)(
    "is OK after %s, where it arrived, with 1 request",
    async (kind) => {
      const t = rigged();
      t.fake.fail({ operation: "WorkProjectUpdate", kind });
      expect((await start(t)).out).toBe(STARTED_NOW);
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
      expect(statusOf(t)).toBe(STARTED);
    },
  );

  const NOT_STARTED =
    'FAILED "Lagoon" is not started in Linear, and the change is not sent again; look at the project before you run the command again\n';

  it.each(["timeout_before", "http_500"] as const)(
    "fails after %s, where it did not arrive, and is not sent again",
    async (kind) => {
      const t = rigged();
      t.fake.fail({ operation: "WorkProjectUpdate", kind });
      const r = await start(t);
      expect([r.code, r.out]).toEqual([1, NOT_STARTED]);
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
      expect(statusOf(t)).toBe(PLANNED);
      expect(queue(t)).toEqual([]);
    },
  );

  it.each(["drop_after", "timeout_after", "http_500", "timeout_before"] as const)(
    "keeps a status that a person set after the send, when the answer was lost: %s",
    async (kind) => {
      const t = rigged();
      // Set after the send and before the look that follows it.
      t.fake.before("WorkProjectUpdate", () =>
        t.fake.before("WorkProjectStatusOf", () => set(t, BACKLOG)),
      );
      t.fake.fail({ operation: "WorkProjectUpdate", kind });
      expect((await start(t)).out).toBe(NOT_STARTED);
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
      expect(statusOf(t)).toBe(BACKLOG);
    },
  );

  it("is not sent a second time after too many requests", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkProjectUpdate", kind: "rate_limit", retryAfterSec: 1 });
    const r = await start(t);
    expect(r.out).toMatch(/^FAILED Linear says there were too many requests; nothing was changed/);
    expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
    expect(statusOf(t)).toBe(PLANNED);
    expect(queue(t)).toEqual([]);
  }, 30_000);

  it.each(["http_500", "forbidden", "graphql_error"] as const)(
    "says it is not known when the answer was lost and the look fails (%s)",
    async (look) => {
      const t = rigged();
      t.fake.before("WorkProjectUpdate", () =>
        t.fake.fail({ operation: "WorkProjectStatusOf", kind: look }),
      );
      t.fake.fail({ operation: "WorkProjectUpdate", kind: "drop_after" });
      const r = await start(t);
      expect([r.code, r.out]).toEqual([
        1,
        'FAILED it is not known whether "Lagoon" was started; look at the project in Linear before you run the command again\n',
      ]);
      expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
      expect(queue(t)).toEqual([]);
    },
  );

  it("is OK when Linear answers in part and the project is started", async () => {
    const t = rigged();
    t.fake.fail({ operation: "WorkProjectUpdate", kind: "partial" });
    expect((await start(t)).out).toBe(STARTED_NOW);
    expect(asked(t, "WorkProjectUpdate")).toHaveLength(1);
  });

  it.each([
    ["forbidden", "FAILED this key may not do that: You do not have permission\n", true],
    ["graphql_error", "FAILED Linear refused: The fake was told to refuse this\n", false],
  ] as const)("passes on %s", async (kind, out, remembered) => {
    const t = rigged();
    t.fake.fail({ operation: "WorkProjectUpdate", kind });
    expect((await start(t)).out).toBe(out);
    expect(ids(t) !== undefined).toBe(remembered);
    expect(statusOf(t)).toBe(PLANNED);
    expect(queue(t)).toEqual([]);
  });

  it.each(["http_500", "timeout_before", "rate_limit"] as const)(
    "changes and queues nothing when the first look at the project fails: %s",
    async (kind) => {
      const t = rigged();
      t.fake.fail({ operation: "WorkProjectStatusOf", kind, retryAfterSec: 3600 });
      const r = await start(t);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/^FAILED nothing was queued or changed: /);
      expect(asked(t, "WorkProjectUpdate")).toEqual([]);
      expect(queue(t)).toEqual([]);
    },
  );

  it("is not done while older changes wait", async () => {
    const t = rigged();
    t.file("status.md", "Going well\n");
    t.fake.fail({ operation: "WorkProjectUpdateCreate", kind: "http_500", times: 9 });
    t.fake.fail({ operation: "WorkFindProjectUpdate", kind: "http_500", times: 9 });
    await project(t, "update", "Harbor", "status.md");
    const r = await start(t);
    expect(r.out).toBe("FAILED older changes are still waiting to be sent; nothing was changed\n");
    expect(asked(t, "WorkProjectUpdate")).toEqual([]);
  });

  it("changes and queues nothing when Linear goes away at the last step", async () => {
    const t = rigged();
    intercept("WorkProjectUpdate", refusedConnection);
    const r = await start(t);
    expect(r.out).toBe(
      "FAILED nothing was queued or changed: Linear cannot be reached (ECONNREFUSED)\n",
    );
    expect(queue(t)).toEqual([]);
  });

  it("changes and queues nothing when Linear is down", async () => {
    const t = rigged();
    const r = await t.away("project", "start", "Lagoon");
    expect(r.out).toMatch(/^FAILED nothing was queued or changed: /);
    expect(queue(t)).toEqual([]);
  });
});

// Linear's schema allows the record of a change to be null, with `success` true.
describe("a status change that Linear answers without the project", () => {
  const noProject = () =>
    Response.json({ data: { projectUpdate: { success: true, project: null } } });

  it.each([
    ["start", "started"],
    ["complete", "completed"],
  ])("is OK for project %s", async (action, done) => {
    const t = rigged();
    intercept("WorkProjectUpdate", noProject);
    const r = await project(t, action, "Lagoon");
    expect([r.code, r.out]).toEqual([0, `OK "Lagoon" ${done}\n`]);
  });
});

describe("a name or title that goes to Linear", () => {
  it.each([
    ["a project name", "name", (key: string) => ["create", `a ${key}`]],
    ["a milestone title", "title", (key: string) => ["milestone", "Harbor", `a ${key}`]],
  ])("is refused as %s when it holds a key, and nothing is sent", async (_n, what, args) => {
    const t = rigged();
    for (const key of [SHAPED, KEY]) {
      const r = await project(t, ...args(key));
      expect(r.out).toBe(`REFUSED the ${what} holds a Linear key\n`);
    }
    expect(t.fake.requests).toEqual([]);
  });

  it.each([
    ["empty", "  ", 2],
    ["200 characters", "n".repeat(200), 0],
    ["201 characters", "n".repeat(201), 2],
  ])("that is %s ends with the right exit code", async (_n, name, code) => {
    const t = rigged();
    const r = await project(t, "create", name);
    expect(r.code).toBe(code);
    expect(t.world.projects).toHaveLength(code === 0 ? 3 : 2);
  });
});

describe("project usage", () => {
  it.each([
    [["project"]],
    [["project", "delete", "Harbor"]],
    [["project", "create"]],
    [["project", "create", "Reef", "--body"]],
    [["project", "update", "Harbor", "a.md", "--health", "fine"]],
    [["project", "complete", "Harbor", "--force"]],
    [["project", "start"]],
    [["project", "start", "Harbor", "--force"]],
  ])("answers %j with exit 2 and sends nothing", async (args) => {
    const t = rigged();
    expect((await t.run(...args)).code).toBe(2);
    expect(t.fake.requests).toEqual([]);
  });
});
