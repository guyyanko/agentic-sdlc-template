import { describe, expect, it } from "vitest";
import { LinearError } from "../../../../scripts/devflow/linear/client.ts";
import type { Entry } from "../../../../scripts/devflow/linear/queue.ts";
import { deliver, documentsTitled } from "../../../../scripts/devflow/linear/write.ts";

/** A Linear that answers each call with the next of these: a failure, or data. */
function scripted(...answers: (LinearError | object)[]) {
  const asked: string[] = [];
  const next = async <T>(doc: string): Promise<T> => {
    asked.push(/(?:query|mutation) (\w+)/.exec(doc)?.[1] as string);
    const answer = answers.shift();
    if (answer instanceof Error || answer === undefined) throw answer;
    return answer as T;
  };
  return { asked, query: next, mutate: next };
}

const comment: Entry = {
  op: "commentCreate",
  ref: "ACME-14",
  what: "comment",
  input: { issueId: "ACME-14", body: "A made-up note" },
  clientId: "c1",
  entry: "e1",
  workspace: "w1",
  attempted: false,
};
const fail = (kind: LinearError["kind"]) => new LinearError(kind, `made up: ${kind}`);
const none = { comments: { nodes: [] } };
/** The look at the issue before a comment is posted. */
const live = { issue: { identifier: "ACME-14", trashed: null } };

describe("a create whose answer was lost", () => {
  it("stays queued when the resend is refused and the second look-up fails", async () => {
    const lost = [live, fail("uncertain"), none, live, fail("rejected"), fail("uncertain")];
    const client = scripted(...lost);
    expect(await deliver(client, comment)).toMatchObject({ status: "keep", maybeWritten: true });
    expect(client.asked).toEqual([
      "WriteReadIssue",
      "WriteCommentCreate",
      "WriteFindComment",
      "WriteReadIssue",
      "WriteCommentCreate",
      "WriteFindComment",
    ]);
  });

  it("is refused when the second look-up finds nothing", async () => {
    const client = scripted(live, fail("uncertain"), none, live, fail("rejected"), none);
    expect(await deliver(client, comment)).toMatchObject({ status: "refused" });
  });
});

describe("the documents of a title", () => {
  it("are only those written exactly so, whatever Linear's filter lets through", async () => {
    const node = (title: string) => ({ id: title, title, content: "" });
    const client = scripted({
      documents: {
        nodes: [node("Notes"), node("notes"), node("Notes ")],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    });
    const found = await documentsTitled(client, { projectId: "p1" }, "Notes");
    expect(found.map((d) => d.title)).toEqual(["Notes"]);
  });
});
