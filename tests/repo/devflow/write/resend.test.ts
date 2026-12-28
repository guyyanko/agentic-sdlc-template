// Which changes the client of a writing command sends again after "too many requests": only those
// that add a record. Every other one must fail, because what was looked at before it is old by then.
import { describe, expect, it } from "vitest";
import * as setup from "../../../../scripts/devflow/linear/gql/setup.ts";
import * as work from "../../../../scripts/devflow/linear/gql/work.ts";
import * as gql from "../../../../scripts/devflow/linear/gql/write.ts";
import { connect } from "../../../../scripts/devflow/linear/write.ts";
import { context } from "../core/helpers.ts";
import { intercept, withRig } from "../work/helpers.ts";

const rigged = withRig();

const ADDS = [
  "SetupLabelCreate",
  "WorkDocumentCreate",
  "WorkMilestoneCreate",
  "WorkProjectCreate",
  "WorkProjectUpdateCreate",
  "WriteCommentCreate",
  "WriteIssueCreate",
  "WriteRelationCreate",
];
/** Every mutation the tool has, by its name. A new one has to be put in one of the two lists. */
const MUTATIONS = [gql, work, setup]
  .flatMap((module) => Object.values(module) as string[])
  .flatMap((doc) => {
    const name = /^\s*mutation (\w+)/.exec(doc)?.[1];
    return name === undefined ? [] : [{ name, doc }];
  });
/**
 * `setup` adds its labels with the client that reads, not with this one. A blocker is sent again
 * too, but only after a new look at its issue, which the client cannot make.
 */
const WAITED = ADDS.filter((name) => !["SetupLabelCreate", "WriteRelationCreate"].includes(name));
const REPLACES = ["ClaimIssue", "WorkDocumentUpdate", "WorkProjectUpdate", "WriteIssueUpdate"];

describe("a mutation that meets too many requests", () => {
  it("is one that adds or one that replaces, and none is left out", () => {
    expect(MUTATIONS.map((m) => m.name).sort()).toEqual([...ADDS, ...REPLACES].sort());
  });

  it.each(MUTATIONS)("is sent again only when it adds: $name", async ({ name, doc }) => {
    const t = rigged();
    let sends = 0;
    intercept(name, () => {
      sends += 1;
      const errors = [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }];
      return Response.json({ errors }, { status: 429, headers: { "Retry-After": "0" } });
    });
    const ctx = context(t.cwd, { ...t.env, HOME: t.home, DEVFLOW_LINEAR_URL: t.fake.url });
    await expect(connect(ctx).client.mutate(doc, {})).rejects.toThrow("too many requests");
    expect(sends).toBe(WAITED.includes(name) ? 2 : 1);
  });
});
