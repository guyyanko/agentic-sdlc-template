import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACME_CONFIG, makeProject, uid } from "../fake/index.ts";
import { ADA, ADA_SECOND, GRACE } from "../write/helpers.ts";
import {
  asked,
  intercept,
  labelId,
  labelNames,
  queue,
  refusedConnection,
  rejected,
  withRig,
} from "./helpers.ts";

const rigged = withRig();

const CLAIM = ["claim", "ACME-14", "--kind", "feat", "--size", "small", "--area", "web"];
const claim = (id: string, ...more: string[]) => [
  "claim",
  id,
  "--kind",
  "feat",
  "--area",
  "web",
  ...more,
];
const IN_PROGRESS = uid(3, 3);
const UNKNOWN =
  "FAILED it is not known whether the claim went through; run devflow linear show ACME-14\n";

/** ACME-14 as a plain task, so that it takes a size. */
function task(number = 14, labels = ["task"]) {
  const t = rigged();
  t.issue(number).labelIds = labels.map((name) => labelId(t.world, name));
  return t.issue(number);
}
const sent = () => asked(rigged(), "ClaimIssue");
const has = (number: number) => labelNames(rigged().world, rigged().issue(number).labelIds);

describe("claim", () => {
  it("assigns a free issue, sets it in progress and labels it, in one update", async () => {
    const t = rigged();
    const issue = task();
    const r = await t.run(...CLAIM);
    expect(r.out).toBe("OK ACME-14 claimed: In Progress, feat, small, web\n");
    expect(issue).toMatchObject({ assigneeId: ADA, stateId: IN_PROGRESS });
    expect(has(14)).toEqual(["feat", "small", "task", "web"]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.variables.input).toEqual({
      assigneeId: ADA,
      stateId: IN_PROGRESS,
      addedLabelIds: ["feat", "small", "web"].map((n) => labelId(t.world, n)),
    });
    const order = t.fake.requests.map((q) => q.operation);
    expect(order.filter((o) => /Claim/.test(o))).toEqual([
      "ReadForClaim",
      "ClaimIssue",
      "ConfirmClaim",
    ]);
    expect(queue(t)).toEqual([]);
  });

  it("says that an issue of mine was already mine", async () => {
    const t = rigged();
    const r = await t.run(...claim("ACME-13", "--again"));
    expect(r.out).toBe(
      "OK ACME-13 claimed: In Progress, feat, web (no size: work package) (was already yours)\n",
    );
    expect(sent()).toHaveLength(1);
  });

  it("moves an issue of my second account to the key's user and says so", async () => {
    const t = rigged();
    const r = await t.run(...claim("ACME-15"));
    expect(r.out).toBe(
      "OK ACME-15 claimed: In Progress, feat, web (no size: work package) (was held by your account ada-second)\n",
    );
    expect(t.issue(15).assigneeId).toBe(ADA);
  });

  it("names the unfinished blockers, and not the finished ones", async () => {
    const t = rigged();
    const blocked = await t.run(...claim("ACME-10"));
    expect(blocked.out).toContain("(blocked by ACME-3)\n");
    t.issue(3).stateId = uid(3, 5);
    const free = await t.run(...claim("ACME-10", "--again"));
    expect(free.out).not.toContain("blocked by");
  });

  it("gives a work package no size: --size is left out and an old size is removed", async () => {
    const t = rigged();
    task(14, ["work-package", "large"]);
    const r = await t.run(...claim("ACME-14", "--size", "medium"));
    expect(r.out).toBe("OK ACME-14 claimed: In Progress, feat, web (no size: work package)\n");
    expect(has(14)).toEqual(["feat", "web", "work-package"]);
  });

  it("replaces an old kind, keeps the size without --size, and keeps all other labels", async () => {
    const t = rigged();
    task(14, ["task", "bug-fix", "medium", "db", "needs-you"]);
    expect((await t.run(...claim("ACME-14"))).code).toBe(0);
    expect(has(14)).toEqual(["db", "feat", "medium", "needs-you", "task", "web"]);
  });

  it("replaces an old size when --size is given", async () => {
    const t = rigged();
    task(14, ["task", "medium", "large"]);
    expect((await t.run(...CLAIM)).code).toBe(0);
    expect(has(14)).toEqual(["feat", "small", "task", "web"]);
  });
});

describe("claim is refused, with nothing sent", () => {
  it("for an issue of grace, naming her", async () => {
    const t = rigged();
    const r = await t.run(...claim("ACME-12"));
    expect(r.out).toBe("REFUSED ACME-12 is assigned to grace; not yours\n");
    expect(sent()).toEqual([]);
    expect(t.issue(12).assigneeId).toBe(GRACE);
  });

  it.each([
    ["another account only", ADA_SECOND],
    ["nobody", ""],
  ])('when "me" holds %s', async (_name, me) => {
    const t = rigged();
    t.env.DEVFLOW_ME = me;
    const r = await t.run(...CLAIM);
    expect(r.out).toBe('REFUSED the user of this key is not in "me", so nothing was changed\n');
    expect(sent()).toEqual([]);
  });

  it.each([
    ["completed", "Done"],
    ["canceled", "Canceled"],
    ["duplicate", "Duplicate"],
  ])("for a %s issue", async (type, name) => {
    const t = rigged();
    const id = uid(3, 9);
    t.world.states.push({
      id,
      teamId: uid(1, 1),
      name: "Duplicate",
      type: "duplicate",
      position: 9,
    });
    t.issue(14).stateId = t.world.states.find((s) => s.name === name && s.type === type)
      ?.id as string;
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(`REFUSED ACME-14 is ${name}; a finished issue cannot be claimed\n`);
    expect(sent()).toEqual([]);
  });

  it("while older changes wait to be sent", async () => {
    const t = rigged();
    t.file("note.md", "A made-up note");
    expect((await t.run("comment", "ACME-16", "note.md")).code).toBe(0);
    t.fake.fail({ operation: "WriteCommentCreate", kind: "http_500", times: 9 });
    t.fake.fail({ operation: "WriteFindComment", kind: "http_500", times: 9 });
    await t.run("comment", "ACME-16", "note.md");
    const r = await t.run(...CLAIM);
    expect(r.out).toBe("FAILED older changes are still waiting to be sent; nothing was changed\n");
    expect(sent()).toEqual([]);
  });

  it.each([
    [["claim", "ACME-14", "--kind", "feat"], "claim needs --kind and --area"],
    [["claim", "ACME-14", "--area", "web"], "claim needs --kind and --area"],
    [["claim", "--kind", "feat", "--area", "web"], "claim takes one issue id"],
    [claim("ACME-14", "--size", "huge"), "--size huge is unknown"],
    [["claim", "ACME-14", "--kind", "feat", "--area", "web,moon"], "--area moon is unknown"],
    [claim("ACME-14", "--force"), "unknown option --force"],
    [claim("ACME-14", "--kind", "feat"), "--kind is there twice"],
    [claim("ACME-14", "--again", "--again"), "--again is there twice"],
    [claim("ACME-14", "--again", "yes"), "claim takes one issue id"],
    [claim("ACME-14", "--again=yes"), "unknown option --again=yes"],
  ])("as bad usage for %j", async (args, why) => {
    const t = rigged();
    const r = await t.run(...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain(why);
    expect(t.fake.requests).toEqual([]);
  });
});

describe("claim when somebody else is faster or Linear is not well", () => {
  it.each([
    ["grace", GRACE],
    ["nobody", null],
  ])("is refused when the look back shows %s", async (name, id) => {
    const t = rigged();
    t.fake.before("ConfirmClaim", () => {
      t.issue(14).assigneeId = id;
    });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(`REFUSED ACME-14 is now assigned to ${name}; not yours\n`);
    expect(sent()).toHaveLength(1);
  });

  it("is OK when the answer was lost but the claim arrived", async () => {
    const t = rigged();
    task();
    t.fake.fail({ operation: "ClaimIssue", kind: "timeout_after" });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe("OK ACME-14 claimed: In Progress, feat, small, web\n");
    expect(sent()).toHaveLength(1);
  });

  it("says that nothing was claimed when it did not arrive, and does not send again", async () => {
    const t = rigged();
    t.fake.fail({ operation: "ClaimIssue", kind: "timeout_before" });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(
      "FAILED the claim of ACME-14 did not arrive; nothing was claimed (assignee: nobody)\n",
    );
    expect(sent()).toHaveLength(1);
    expect(t.issue(14).assigneeId).toBeNull();
    expect(queue(t)).toEqual([]);
  });

  it("does not take an issue that was already mine for a claim that did not arrive", async () => {
    const t = rigged();
    t.fake.fail({ operation: "ClaimIssue", kind: "timeout_before" });
    const r = await t.run(...claim("ACME-13", "--again"));
    expect(r.out).toBe(
      "FAILED the claim of ACME-13 did not arrive; nothing was claimed (assignee: ada)\n",
    );
  });

  it.each([
    ["the answer was lost", [{ operation: "ClaimIssue", kind: "timeout_after" as const }]],
    ["the claim was answered", []],
  ])("says that it is not known when %s and the look back fails", async (_name, faults) => {
    const t = rigged();
    for (const fault of faults) t.fake.fail(fault);
    t.fake.fail({ operation: "ConfirmClaim", kind: "http_500" });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(UNKNOWN);
    expect(sent()).toHaveLength(1);
  });

  it("changes and queues nothing when Linear is down", async () => {
    const t = rigged();
    task();
    expect((await t.run(...CLAIM)).code).toBe(0);
    const r = await t.away(...CLAIM);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^FAILED nothing was queued or changed: Linear cannot be reached/);
    expect(queue(t)).toEqual([]);
    expect(rejected(t)).toEqual([]);
  });

  it("fails once on a rate limit, with nothing queued", async () => {
    const t = rigged();
    t.fake.fail({ operation: "ClaimIssue", kind: "rate_limit", retryAfterSec: 999 });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(
      "FAILED Linear says there were too many requests; nothing was changed; try again in 999 seconds\n",
    );
    expect(sent()).toHaveLength(1);
    expect(queue(t)).toEqual([]);
  });

  it("passes on a refusal, sends it once and forgets the remembered ids", async () => {
    const t = rigged();
    expect((await t.run(...claim("ACME-10"))).code).toBe(0);
    const ids = () => t.state<Record<string, unknown>>("ids").ACME;
    expect(ids()).toBeDefined();
    const web = t.world.labels.find((l) => l.name === "web");
    if (web) web.retired = true;
    const r = await t.run(...CLAIM);
    expect(r.out).toBe("FAILED ACME-14 was not claimed. Linear refused: the label is retired\n");
    expect(sent()).toHaveLength(2);
    expect(ids()).toBeUndefined();
  });

  it("says when this key may not claim, and keeps the remembered ids", async () => {
    const t = rigged();
    t.fake.fail({ operation: "ClaimIssue", kind: "forbidden" });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(
      "FAILED ACME-14 was not claimed. this key may not do that: You do not have permission\n",
    );
    expect(t.state<Record<string, unknown>>("ids").ACME).toBeDefined();
    expect(sent()).toHaveLength(1);
  });
});

describe("claim looks once more before it says anything", () => {
  it("is OK when Linear answered in part and the claim arrived, sent once", async () => {
    const t = rigged();
    task();
    t.fake.fail({ operation: "ClaimIssue", kind: "partial" });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe("OK ACME-14 claimed: In Progress, feat, small, web\n");
    expect(sent()).toHaveLength(1);
    expect(asked(t, "ConfirmClaim")).toHaveLength(1);
    expect(t.state<Record<string, unknown>>("ids").ACME).toBeUndefined();
  });

  it("is not known when Linear refused and the look back fails", async () => {
    const t = rigged();
    t.fake.fail({ operation: "ClaimIssue", kind: "partial" });
    t.fake.fail({ operation: "ConfirmClaim", kind: "http_500" });
    expect((await t.run(...CLAIM)).out).toBe(UNKNOWN);
    expect(sent()).toHaveLength(1);
  });

  it("takes success: false for a refusal, also for an issue that was already mine", async () => {
    const t = rigged();
    intercept("ClaimIssue", () =>
      Response.json({ data: { issueUpdate: { success: false, issue: null } } }),
    );
    const r = await t.run(...claim("ACME-13", "--again"));
    expect(r.out).toBe("FAILED ACME-13 was not claimed. Linear did not do it\n");
  });

  it("changes nothing when Linear cannot be reached for the claim itself", async () => {
    const t = rigged();
    intercept("ClaimIssue", refusedConnection);
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(
      "FAILED nothing was queued or changed: Linear cannot be reached (ECONNREFUSED)\n",
    );
    expect(asked(t, "ConfirmClaim")).toEqual([]);
    expect(queue(t)).toEqual([]);
  });

  it.each([
    ["is in another state", uid(3, 2), ["work-package", "feat", "web"]],
    ["still has an old kind", IN_PROGRESS, ["work-package", "feat", "web", "bug-fix"]],
  ])("does not count a lost claim as arrived when my issue %s", async (_name, state, labels) => {
    const t = rigged();
    const issue = task(13, labels);
    issue.stateId = state;
    t.fake.fail({ operation: "ClaimIssue", kind: "timeout_before" });
    const r = await t.run(...claim("ACME-13", "--again"));
    expect(r.out).toBe(
      "FAILED the claim of ACME-13 did not arrive; nothing was claimed (assignee: ada)\n",
    );
  });
});

describe("claim, the less usual cases", () => {
  it("keeps the labels it set when the same claim is made again", async () => {
    const t = rigged();
    task();
    await t.run(...CLAIM);
    const again = await t.run(...CLAIM, "--again");
    expect(again.out).toBe(
      "OK ACME-14 claimed: In Progress, feat, small, web (was already yours)\n",
    );
    expect(has(14)).toEqual(["feat", "small", "task", "web"]);
    expect(sent()[1]?.variables.input).toEqual({ assigneeId: ADA, stateId: IN_PROGRESS });
  });

  it("sees a work-package label beyond the first page of labels", async () => {
    const t = rigged();
    const [first] = t.world.labels;
    if (!first) throw new Error("no label");
    const many = Array.from({ length: 100 }, (_, n) => ({
      ...first,
      id: uid(20, n),
      name: `tag-${n}`,
    }));
    t.world.labels.push(...many);
    t.issue(14).labelIds = [...many.map((l) => l.id), labelId(t.world, "work-package")];
    const r = await t.run(...CLAIM);
    expect(r.out).toBe("OK ACME-14 claimed: In Progress, feat, web (no size: work package)\n");
    expect(asked(t, "ReadForClaim")).toHaveLength(2);
  });

  it("follows its look at the issue with the change at once, and reads blockers after", async () => {
    const t = rigged();
    await t.run(...claim("ACME-10"));
    const order = t.fake.requests.map((q) => q.operation);
    expect(order.slice(order.indexOf("ReadForClaim"))).toEqual([
      "ReadForClaim",
      "ClaimIssue",
      "ConfirmClaim",
      "ReadBlockers",
    ]);
  });

  it("is still OK when the blockers cannot be read after it", async () => {
    const t = rigged();
    t.fake.fail({ operation: "ReadBlockers", kind: "http_500" });
    const r = await t.run(...claim("ACME-10"));
    expect(r.out).toBe(
      "OK ACME-10 claimed: In Progress, feat, web (no size: work package) (blockers could not be read)\n",
    );
  });

  it("holds the queue lock from its look to its look back", async () => {
    const t = rigged();
    const lock = () => join(dirname(t.stateFile("queue")), "queue.lock");
    const held: boolean[] = [];
    for (const operation of ["ReadForClaim", "ClaimIssue", "ConfirmClaim"]) {
      t.fake.before(operation, () => held.push(existsSync(lock())));
    }
    expect((await t.run(...CLAIM)).code).toBe(0);
    expect(held).toEqual([true, true, true]);
    expect(existsSync(lock())).toBe(false);
  });
});

const HELD = (id: string, state: string) =>
  `REFUSED ${id} is already claimed by your account (${state}); another agent may be on it. Only to go on with your own work: add --again\n`;

describe("a second claim", () => {
  it.each([
    ["the key's account, In Progress", ADA, 3, "In Progress"],
    ["my other account, In Progress", ADA_SECOND, 3, "In Progress"],
    ["the key's account, In Review", ADA, 4, "In Review"],
  ])("is refused with nothing sent when %s holds the issue", async (_name, who, state, name) => {
    const t = rigged();
    Object.assign(t.issue(14), { assigneeId: who, stateId: uid(3, state) });
    const r = await t.run(...CLAIM);
    expect(r.out).toBe(HELD("ACME-14", name));
    expect(r.code).toBe(1);
    expect(sent()).toEqual([]);
    expect(t.issue(14)).toMatchObject({ assigneeId: who, stateId: uid(3, state) });
  });

  it.each([
    ["Backlog", 1],
    ["Todo", 2],
  ])("is not needed for an issue of mine that a person left in %s", async (_name, state) => {
    const t = rigged();
    Object.assign(t.issue(14), { assigneeId: ADA, stateId: uid(3, state) });
    const r = await t.run(...CLAIM);
    expect(r.out).toContain("(was already yours)\n");
    expect(t.issue(14).stateId).toBe(IN_PROGRESS);
  });

  it("with --again takes an issue of my other account and says who held it", async () => {
    const t = rigged();
    Object.assign(t.issue(14), { assigneeId: ADA_SECOND, stateId: IN_PROGRESS });
    const r = await t.run(...CLAIM, "--again");
    expect(r.out).toContain("(was held by your account ada-second)\n");
    expect(t.issue(14).assigneeId).toBe(ADA);
  });

  it("with --again on a free issue changes nothing about the claim", async () => {
    const t = rigged();
    task();
    const r = await t.run(...CLAIM, "--again");
    expect(r.out).toBe("OK ACME-14 claimed: In Progress, feat, small, web\n");
    expect(sent()).toHaveLength(1);
  });

  it("is still OK when the answer of a claim with --again was lost but it arrived", async () => {
    const t = rigged();
    Object.assign(t.issue(14), { assigneeId: ADA_SECOND, stateId: IN_PROGRESS });
    t.fake.fail({ operation: "ClaimIssue", kind: "timeout_after" });
    const r = await t.run(...CLAIM, "--again");
    expect(r.code).toBe(0);
    expect(sent()).toHaveLength(1);
  });

  it.each(["one checkout", "two checkouts"])(
    "from two processes at once in %s: one OK, one REFUSED, one claim sent",
    async (layout) => {
      const t = rigged();
      // Long enough that the answer held back below is not a timeout.
      t.env.DEVFLOW_TIMEOUT_MS = "20000";
      // The first claim is held until the other process has looked at the issue, or for a while.
      // With the lock it cannot look before this claim is through.
      t.fake.before("ClaimIssue", async () => {
        const end = Date.now() + 3000;
        while (asked(t, "ReadForClaim").length < 2 && Date.now() < end) {
          await new Promise((done) => setTimeout(done, 10));
        }
      });
      const other = layout === "one checkout" ? t.cwd : makeProject({ config: ACME_CONFIG }).cwd;
      const runs = await Promise.all([t.child(...CLAIM).done, t.childIn(other, ...CLAIM).done]);
      expect(runs.map((r) => r.out.split(" ")[0]).sort()).toEqual(["OK", "REFUSED"]);
      expect(runs.find((r) => r.code === 1)?.out).toBe(HELD("ACME-14", "In Progress"));
      expect(sent()).toHaveLength(1);
    },
    60_000,
  );
});

// "Too many requests" names a wait. The look before the claim is old by the end of it.
describe("a claim that Linear asks to send later", () => {
  const TOO_MANY = /^FAILED Linear says there were too many requests; nothing was changed/;
  const DONE = uid(3, 5);
  type Meanwhile = [string, Record<string, unknown>, number, string];

  it.each<Meanwhile>([
    ["a person takes it", { assigneeId: GRACE }, 1, "ACME-14 is assigned to grace; not yours"],
    ["it is moved to Done", { stateId: DONE }, 1, "ACME-14 is Done; a finished issue"],
    ["it is deleted", { trashed: true }, 1, "ACME-14 is deleted in Linear"],
    ["a wait of 0 seconds", { stateId: DONE }, 0, "ACME-14 is Done; a finished issue"],
  ])(
    "is not sent a second time: %s",
    async (_name, change, retryAfterSec, next) => {
      const t = rigged();
      const issue = task();
      // A person changes the issue while the command would be waiting.
      t.fake.before("ClaimIssue", () => void Object.assign(issue, change));
      t.fake.fail({ operation: "ClaimIssue", kind: "rate_limit", retryAfterSec });
      const r = await t.run(...CLAIM);
      expect(r.out).toMatch(TOO_MANY);
      expect(r.code).toBe(1);
      expect(sent()).toHaveLength(1);
      expect(issue).toMatchObject(change);
      expect(has(14)).toEqual(["task"]);
      expect(queue(t)).toEqual([]);
      // Run again, it looks afresh and applies the same rules.
      expect((await t.run(...CLAIM)).out).toContain(`REFUSED ${next}`);
      expect(sent()).toHaveLength(1);
    },
    30_000,
  );

  it("still waits and asks again for the look, which changes nothing", async () => {
    const t = rigged();
    t.fake.fail({ operation: "ReadForClaim", kind: "rate_limit", retryAfterSec: 1 });
    expect((await t.run(...claim("ACME-10"))).code).toBe(0);
    expect(asked(t, "ReadForClaim")).toHaveLength(2);
    expect(sent()).toHaveLength(1);
  }, 30_000);

  it("reads a size label that is not remembered before it looks, not after", async () => {
    const t = rigged();
    task();
    // The remembered labels are from a time without "small".
    const at = t.world.labels.findIndex((l) => l.name === "small");
    const [small] = t.world.labels.splice(at, 1);
    expect((await t.run(...claim("ACME-10"))).code).toBe(0);
    t.world.labels.push(small as (typeof t.world.labels)[number]);
    t.fake.requests.length = 0;
    expect((await t.run(...CLAIM)).code).toBe(0);
    const order = t.fake.requests.map((q) => q.operation);
    expect(order).toContain("IdsLabels");
    expect(order[order.indexOf("ClaimIssue") - 1]).toBe("ReadForClaim");
  });

  it("claims a work package although its size label is missing, as it takes none", async () => {
    const t = rigged();
    t.world.labels = t.world.labels.filter((l) => l.name !== "small");
    const r = await t.run(...CLAIM);
    expect(r.out).toBe("OK ACME-14 claimed: In Progress, feat, web (no size: work package)\n");
  });

  it("fails, without a look at the issue, when the early read of the size label fails", async () => {
    const t = rigged();
    task();
    // The remembered labels are from a time without "small", so it is read again.
    const at = t.world.labels.findIndex((l) => l.name === "small");
    const [small] = t.world.labels.splice(at, 1);
    expect((await t.run(...claim("ACME-10"))).code).toBe(0);
    t.world.labels.push(small as (typeof t.world.labels)[number]);
    t.fake.requests.length = 0;
    t.fake.fail({ operation: "IdsLabels", kind: "rate_limit", retryAfterSec: 999 });
    const r = await t.run(...CLAIM);
    expect(r.out).toMatch(/too many requests/);
    expect(r.code).toBe(1);
    expect(asked(t, "ReadForClaim")).toEqual([]);
    expect(sent()).toEqual([]);
  });
});
