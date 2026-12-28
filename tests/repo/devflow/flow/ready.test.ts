// The request that the other tests and the examples of the help start from must be one that the
// real request.sh takes all the way.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, DEMO, PR_URL, readyRequest, sandbox } from "./helpers.ts";

vi.setConfig({ testTimeout: 180_000 });
afterEach(cleanup);

describe("a ready request of the test project", () => {
  it("is opened as a pull request and then closed by the real request.sh", async () => {
    const s = await sandbox();
    await readyRequest(s);
    await s.git("switch", "-q", `build/${DEMO}`);
    const body = `.build/requests/${DEMO}/pr.md`;
    const pr = await s.team("pr", DEMO, "--title", "feat(web): add a", "--body-file", body);
    expect(pr.out, pr.err).toContain(`RESULT ${DEMO} PR_OPEN ${PR_URL}`);
    s.prView("MERGED", await s.git("rev-parse", "HEAD"));
    const closed = await s.team("close", DEMO);
    expect(closed.out, closed.err).toContain(`RESULT ${DEMO} CLOSED`);
  });
});
