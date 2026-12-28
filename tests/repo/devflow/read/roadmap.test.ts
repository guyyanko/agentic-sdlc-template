import { describe, expect, it } from "vitest";
import {
  byIdentifier,
  type Candidate,
  choose,
  currentProject,
  labelIs,
  questionsBelow,
  startedInOrder,
} from "../../../../scripts/devflow/linear/roadmap.ts";

const rules = { me: ["me"], openStates: ["Backlog", "Todo"], wanted: ["work-package"] };
const work = (number: number, change: Partial<Candidate> = {}): Candidate => ({
  id: `i${number}`,
  identifier: `ACME-${number}`,
  title: "Made up",
  sortOrder: 1,
  state: { name: "Todo", type: "unstarted" },
  assignee: null,
  labels: [{ name: "work-package", group: null }],
  project: { id: "p1" },
  milestone: { id: "m1" },
  ...change,
});
const milestones = [{ id: "m1", name: "M1", sortOrder: 1 }];
const pick = (issues: Candidate[], blockers = new Map(), questions = new Map()) =>
  choose({ milestones, issues, blockers, questions, rules });

describe("the choice of next", () => {
  it("settles equal sortOrder by identifier, by number, whatever order the data comes in", () => {
    for (const issues of [
      [work(10), work(9)],
      [work(9), work(10)],
    ]) {
      expect(pick(issues).pick?.issue.identifier).toBe("ACME-9");
    }
    expect(byIdentifier("ACME-9", "ACME-10")).toBeLessThan(0);
  });

  it("takes the lower sortOrder first, whatever the numbers", () => {
    const issues = [work(9, { sortOrder: 2 }), work(10, { sortOrder: 1 })];
    expect(pick(issues).pick?.issue.identifier).toBe("ACME-10");
  });

  it("gives every reason that holds, a canceled blocker with its state", () => {
    const issue = work(1, {
      assignee: { id: "other", name: "grace" },
      state: { name: "In Review", type: "started" },
    });
    const blockers = new Map([
      [
        "i1",
        [
          { identifier: "ACME-8", state: { name: "Canceled", type: "canceled" } },
          { identifier: "ACME-7", state: { name: "Done", type: "completed" } },
        ],
      ],
    ]);
    const { skipped } = pick([issue], blockers, new Map([["i1", ["ACME-20"]]]));
    expect(skipped).toEqual([
      {
        identifier: "ACME-1",
        reasons: [
          "blocked by ACME-8 (Canceled)",
          "waits on ACME-20 (needs-you)",
          "assigned to grace",
          "state is In Review",
        ],
      },
    ]);
  });

  it("does not skip an issue that is mine, or one whose blockers are all done", () => {
    const issue = work(1, { assignee: { id: "ME", name: "ada" } });
    const done = [{ identifier: "ACME-7", state: { name: "Done", type: "completed" } }];
    expect(pick([issue], new Map([["i1", done]])).pick?.issue.identifier).toBe("ACME-1");
  });

  it("orders started projects by sortOrder, drops the ignored and takes the first busy one", () => {
    const projects = [
      { id: "p3", name: "Third", sortOrder: 3 },
      { id: "p1", name: "First", sortOrder: 1 },
      { id: "p2", name: "Second", sortOrder: 2 },
    ];
    const ordered = startedInOrder(projects, ["first"]);
    expect(ordered.map((p) => p.id)).toEqual(["p2", "p3"]);
    const finished = work(1, { project: { id: "p2" }, state: { name: "Done", type: "completed" } });
    expect(currentProject(ordered, [finished, work(2, { project: { id: "p3" } })])?.id).toBe("p3");
    expect(currentProject(ordered, [finished])).toBeNull();
  });

  it("marks every issue above a question, and stops in a circle", () => {
    const parents = new Map([
      ["q", "b"],
      ["b", "a"],
      ["a", "q"],
    ]);
    const below = questionsBelow([{ id: "q", identifier: "ACME-20" }], parents);
    expect([...below]).toEqual([
      ["b", ["ACME-20"]],
      ["a", ["ACME-20"]],
    ]);
  });

  it("knows a label by its name or as Group/Name, without regard to case", () => {
    const label = { name: "Web", group: "Area" };
    expect(labelIs(label, "web")).toBe(true);
    expect(labelIs(label, "area/WEB")).toBe(true);
    expect(labelIs(label, "size/web")).toBe(false);
  });
});
