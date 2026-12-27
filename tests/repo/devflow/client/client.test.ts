import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  allPages,
  createClient,
  LINEAR_URL,
  LinearError,
} from "../../../../scripts/devflow/linear/client.ts";

// Joined at run time, so no scanner takes it for a real key.
const KEY = ["lin", "api", "x".repeat(40)].join("_");
const QUERY = "query Ping { viewer { id } }";
const WRITE = "mutation Poke($id: String!) { issueUpdate(id: $id, input: {}) { success } }";

type Seen = { method: string; headers: IncomingMessage["headers"]; body: string };
type Handler = (res: ServerResponse, n: number, socket: Socket) => void;

const closers: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const close of closers.splice(0)) close();
});

async function serve(handler: Handler): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({ method: req.method ?? "", headers: req.headers, body });
      handler(res, seen.length, req.socket);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.close();
    server.closeAllConnections();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`, seen };
}

const reply =
  (status: number, body: unknown, headers: Record<string, string> = {}): Handler =>
  (res) => {
    res.writeHead(status, headers);
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };

const refusal = (extensions: object, message = "No") => ({ errors: [{ message, extensions }] });
const good = { data: { viewer: { id: "v" } } };

const client = (url: string, o: { timeoutMs?: number; maxWaitSec?: number; key?: string } = {}) =>
  createClient({ key: KEY, url, timeoutMs: 5000, maxWaitSec: 2, ...o });

async function errorOf(promise: Promise<unknown>): Promise<LinearError> {
  const error = await promise.then(
    () => {
      throw new Error("it did not fail");
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LinearError);
  return error as LinearError;
}

describe("a request", () => {
  it("is a POST of JSON with the key as it is and the operation named", async () => {
    const server = await serve(reply(200, good));
    expect(await client(server.url).query(QUERY)).toEqual(good.data);
    const sent = server.seen[0] as Seen;
    expect(sent.method).toBe("POST");
    expect(sent.headers.authorization).toBe(KEY);
    expect(sent.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(sent.body)).toEqual({ query: QUERY, variables: {}, operationName: "Ping" });
  });

  it("sends the variables and the mutation's name", async () => {
    const server = await serve(reply(200, good));
    await client(server.url).mutate(WRITE, { id: "i" });
    expect(JSON.parse((server.seen[0] as Seen).body)).toMatchObject({
      operationName: "Poke",
      variables: { id: "i" },
    });
  });

  it("is not sent when the text names no operation", async () => {
    const server = await serve(reply(200, good));
    await expect(client(server.url).query("{ viewer { id } }")).rejects.toThrow(
      "names no operation",
    );
    expect(server.seen).toHaveLength(0);
  });

  it("has Linear's address as the constant", () => {
    expect(LINEAR_URL).toBe("https://api.linear.app/graphql");
  });
});

describe("the kinds of failure", () => {
  it("is unreachable when nothing listens", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    const error = await errorOf(client(`http://127.0.0.1:${port}/`).mutate(WRITE));
    expect(error.kind).toBe("unreachable");
    expect(error.message).toContain("ECONNREFUSED");
    expect(error.message).not.toContain("may have been made");
  });

  const failedFetch = (cause: unknown) =>
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed", { cause })));

  it.each(
    "ENOTFOUND EAI_AGAIN ECONNREFUSED ENETUNREACH ENETDOWN EHOSTUNREACH UND_ERR_CONNECT_TIMEOUT".split(
      " ",
    ),
  )("is unreachable for the network code %s", async (code) => {
    failedFetch({ code });
    expect((await errorOf(client("http://127.0.0.1:1/").mutate(WRITE))).kind).toBe("unreachable");
  });

  it.each([
    ["all attempts never left", ["ECONNREFUSED", "ENETUNREACH"], "unreachable"],
    ["one attempt may have arrived", ["ECONNREFUSED", "ECONNRESET"], "uncertain"],
    ["there was no attempt to judge", [], "uncertain"],
  ])("judges several attempts: %s", async (_name, codes, kind) => {
    failedFetch({ errors: codes.map((code) => ({ code })) });
    expect((await errorOf(client("http://127.0.0.1:1/").mutate(WRITE))).kind).toBe(kind);
  });

  it.each([{ code: "ECONNRESET" }, { code: "UND_ERR_SOCKET" }, undefined])(
    "is uncertain for the cause %o",
    async (cause) => {
      failedFetch(cause);
      expect((await errorOf(client("http://127.0.0.1:1/").mutate(WRITE))).kind).toBe("uncertain");
    },
  );

  it("is uncertain when no answer comes in time", async () => {
    const server = await serve(() => {});
    const error = await errorOf(client(server.url, { timeoutMs: 150 }).mutate(WRITE));
    expect(error.kind).toBe("uncertain");
    expect(error.message).toContain("no answer within 0.15 seconds");
    expect(error.message).toContain("a change may have been made");
  });

  it("is uncertain when the answer stops half way", async () => {
    const server = await serve((res) => {
      res.writeHead(200);
      res.write('{"data":');
    });
    const error = await errorOf(client(server.url, { timeoutMs: 150 }).query(QUERY));
    expect(error.kind).toBe("uncertain");
    expect(error.message).not.toContain("may have been made");
  });

  it("is uncertain when the connection is cut after sending", async () => {
    const server = await serve((_res, _n, socket) => socket.destroy());
    const error = await errorOf(client(server.url).mutate(WRITE));
    expect(error.kind).toBe("uncertain");
    expect(server.seen).toHaveLength(1);
  });

  it.each([
    ["a 500", 500, refusal({ type: "invalid input" })],
    ["a 502 that is not JSON", 502, "<html>"],
    ["an answer that is not JSON", 200, "<html>"],
    ["a 400 that is not JSON", 400, "bad"],
    ["JSON without data", 200, {}],
    ["data that is null", 200, { data: null }],
    ["an internal error", 200, refusal({ type: "internal error" })],
    ["a network error", 200, refusal({ type: "network error" })],
    ["a lock timeout", 200, refusal({ type: "lock timeout" })],
    ["the code INTERNAL_SERVER_ERROR", 200, refusal({ code: "INTERNAL_SERVER_ERROR" })],
  ])("is uncertain for %s", async (_name, status, body) => {
    const server = await serve(reply(status, body));
    expect((await errorOf(client(server.url).query(QUERY))).kind).toBe("uncertain");
  });

  it.each([301, 302, 307, 308])(
    "does not follow a %i redirect and is uncertain",
    async (status) => {
      const elsewhere = await serve(reply(200, good));
      const server = await serve(reply(status, "", { Location: elsewhere.url }));
      const error = await errorOf(client(server.url).mutate(WRITE));
      expect(error.kind).toBe("uncertain");
      expect(error.message).toContain("redirect");
      expect(elsewhere.seen).toHaveLength(0);
    },
  );

  it.each([
    ["status 401", 401, "nope"],
    ["status 401 with errors", 401, refusal({ type: "invalid input" })],
    ["the type at another status", 200, refusal({ type: "Authentication Error" })],
    ["the code", 400, refusal({ code: "AUTHENTICATION_ERROR" })],
  ])("is auth for %s", async (_name, status, body) => {
    const server = await serve(reply(status, body));
    expect((await errorOf(client(server.url).query(QUERY))).kind).toBe("auth");
  });

  it.each([
    ["status 403", 403, "nope"],
    ["status 403 with errors", 403, refusal({})],
    ["the type", 200, refusal({ type: "forbidden" })],
    ["the code", 200, refusal({ code: "FORBIDDEN" })],
  ])("is forbidden for %s", async (_name, status, body) => {
    const server = await serve(reply(status, body));
    expect((await errorOf(client(server.url).query(QUERY))).kind).toBe("forbidden");
  });

  it.each([
    ["errors", 200, refusal({ type: "invalid input" }, "Title is too long")],
    ["errors beside data", 200, { ...good, ...refusal({}, "Title is too long") }],
    ["errors with status 400", 400, refusal({ type: "graphql error" }, "Title is too long")],
  ])("is rejected for %s", async (_name, status, body) => {
    const server = await serve(reply(status, body));
    const error = await errorOf(client(server.url).mutate(WRITE));
    expect(error.kind).toBe("rejected");
    expect(error.message).toBe("Linear refused: Title is too long");
  });

  it("is rejected for a 4xx that says nothing", async () => {
    const server = await serve(reply(404, {}));
    expect((await errorOf(client(server.url).query(QUERY))).kind).toBe("rejected");
  });

  it("keeps no bidirectional, zero-width or other hidden character, and no colour code", async () => {
    const hidden = "\u202e\u2066\u2069\u200b\u200e\u061c\ufeff\u00ad\u{e0041}";
    const server = await serve(reply(200, refusal({}, `a${hidden}b\u001b[31mc\u2028d\u0085e`)));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.message).toBe("Linear refused: ab c d e");
  });

  it("takes out a key that hidden characters split", async () => {
    const split = `${KEY.slice(0, 10)}\u200b${KEY.slice(10)}`;
    const server = await serve(reply(200, refusal({}, `bad ${split}`)));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.message).toBe("Linear refused: bad [key]");
  });

  it("cuts between characters, not through one", async () => {
    const server = await serve(reply(200, refusal({}, "\u{1f600}".repeat(200))));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.message).toBe(`Linear refused: ${"\u{1f600}".repeat(159)}…`);
  });

  it.each([
    ["the words for people come first", { userPresentableMessage: "For you" }, "raw", "For you"],
    ["an empty one gives way to the message", { userPresentableMessage: "" }, "raw", "raw"],
    ["a hidden-only one gives way", { userPresentableMessage: "\u200b" }, "raw", "raw"],
    ["one that is no text gives way", { userPresentableMessage: { a: 1 } }, "raw", "raw"],
    ["a message that is no text is not shown", {}, { a: 1 }, "no reason given"],
    ["both empty", { userPresentableMessage: "" }, "", "no reason given"],
  ])("gives a reason: %s", async (_name, extensions, message, said) => {
    const server = await serve(reply(200, { errors: [{ message, extensions }] }));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.message).toBe(`Linear refused: ${said}`);
  });

  it.each([
    ["an object", { message: "x" }],
    ["a text", "x"],
    ["a number", 0],
    ["false", false],
  ])("is uncertain when errors is %s beside data", async (_name, errors) => {
    const server = await serve(reply(200, { ...good, errors }));
    expect((await errorOf(client(server.url).query(QUERY))).kind).toBe("uncertain");
  });

  it.each([[[]], [null]])("accepts data when errors is %j", async (errors) => {
    const server = await serve(reply(200, { ...good, errors }));
    expect(await client(server.url).query(QUERY)).toEqual(good.data);
  });

  it("has the name LinearError and a message of one clean, short line", async () => {
    const message = `first\nOK done\u001b[31m ${"y".repeat(500)}`;
    const server = await serve(reply(200, refusal({}, message)));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.name).toBe("LinearError");
    expect(error.message.startsWith("Linear refused: first OK done  yyy")).toBe(true);
    expect(error.message.length).toBeLessThanOrEqual(200);
  });
});

describe("a rate limit", () => {
  const limited = (headers: Record<string, string>, times: number): Handler => {
    return (res, n, socket) => {
      const body = refusal({ code: "RATELIMITED" });
      if (n <= times) reply(429, body, headers)(res, n, socket);
      else reply(200, good)(res, n, socket);
    };
  };

  it("waits the short time asked for, once, and succeeds", async () => {
    const server = await serve(limited({ "Retry-After": "1" }, 1));
    const from = performance.now();
    expect(await client(server.url).mutate(WRITE)).toEqual(good.data);
    expect(performance.now() - from).toBeGreaterThanOrEqual(950);
    expect(server.seen).toHaveLength(2);
  });

  it("waits when the time asked for is exactly the longest allowed", async () => {
    const server = await serve(limited({ "Retry-After": "1" }, 1));
    expect(await client(server.url, { maxWaitSec: 1 }).query(QUERY)).toEqual(good.data);
  });

  it("fails at once and names the seconds when the wait is long", async () => {
    const server = await serve(limited({ "Retry-After": "120" }, 1));
    const error = await errorOf(client(server.url).mutate(WRITE));
    expect(error.kind).toBe("rate_limited");
    expect(error.retryAfterSec).toBe(120);
    expect(error.message).toContain("in 120 seconds");
    expect(error.message).toContain("nothing was changed");
    expect(server.seen).toHaveLength(1);
  });

  it("fails after a second 429", async () => {
    const server = await serve(limited({ "Retry-After": "0" }, 2));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.kind).toBe("rate_limited");
    expect(server.seen).toHaveLength(2);
  });

  it.each([
    ["no Retry-After", {}],
    ["a word", { "Retry-After": "soon" }],
    ["a negative number", { "Retry-After": "-5" }],
    ["a date", { "Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT" }],
    ["a huge number", { "Retry-After": "9".repeat(400) }],
  ])("fails at once, without waiting, for %s", async (_name, headers) => {
    const server = await serve(limited(headers as Record<string, string>, 1));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.kind).toBe("rate_limited");
    expect(error.retryAfterSec).toBeUndefined();
    expect(error.message).toContain("try again later");
    expect(server.seen).toHaveLength(1);
  });

  it("is known from the code of a later error", async () => {
    const body = {
      errors: [
        ...refusal({ type: "invalid input" }).errors,
        ...refusal({ code: "RATELIMITED" }).errors,
      ],
    };
    const server = await serve(reply(400, body));
    expect((await errorOf(client(server.url).query(QUERY))).kind).toBe("rate_limited");
  });

  it.each([
    ["the code at status 400", 400, { code: "RATELIMITED" }],
    ["the type at status 200", 200, { type: "ratelimited" }],
    ["a bare 429", 429, {}],
  ])("is known from %s", async (_name, status, extensions) => {
    const server = await serve(reply(status, refusal(extensions)));
    expect((await errorOf(client(server.url).query(QUERY))).kind).toBe("rate_limited");
  });
});

describe("the key", () => {
  const everything = (value: unknown) => inspect(value, { depth: null, showHidden: true });

  it("is not in the client, however it is printed", () => {
    expect(everything({ key: KEY })).toContain(KEY);
    expect(everything(client("http://127.0.0.1:1/"))).not.toContain(KEY);
  });

  it("is taken out of what Linear says", async () => {
    const server = await serve(reply(200, refusal({}, `bad key ${KEY} here`)));
    const error = await errorOf(client(server.url).query(QUERY));
    expect(error.message).toBe("Linear refused: bad key [key] here");
    expect(everything(error)).not.toContain(KEY);
  });

  it.each([
    ["a line break", `${KEY}\nmore`],
    ["a letter outside ASCII", `${KEY}é`],
    ["nothing", ""],
  ])("with %s is refused before anything is sent, and not shown", async (_name, key) => {
    const server = await serve(reply(200, good));
    const error = await errorOf(client(server.url, { key }).query(QUERY));
    expect(error.kind).toBe("auth");
    expect(everything(error)).not.toContain(KEY);
    expect(server.seen).toHaveLength(0);
  });

  it("is in no error of a failed connection", async () => {
    const server = await serve((_res, _n, socket) => socket.destroy());
    const error = await errorOf(client(server.url).query(QUERY));
    expect(everything(error)).not.toContain(KEY);
  });
});

describe("allPages", () => {
  const pages = (list: [number[], boolean, string | null][]) => {
    const asked: (string | null)[] = [];
    const fetchPage = async (after: string | null) => {
      asked.push(after);
      const [nodes, hasNextPage, endCursor] = list[asked.length - 1] as (typeof list)[number];
      return { nodes, pageInfo: { hasNextPage, endCursor } };
    };
    return { asked, fetchPage };
  };

  it("reads every page, each after the one before", async () => {
    const { asked, fetchPage } = pages([
      [[1, 2], true, "b"],
      [[3], true, "c"],
      [[], false, null],
    ]);
    expect(await allPages(fetchPage)).toEqual([1, 2, 3]);
    expect(asked).toEqual([null, "b", "c"]);
  });

  it("fails when a cursor repeats", async () => {
    const { asked, fetchPage } = pages([
      [[1], true, "a"],
      [[2], true, "b"],
      [[3], true, "a"],
      [[4], false, null],
    ]);
    await expect(allPages(fetchPage)).rejects.toThrow("repeated a page");
    expect(asked).toHaveLength(3);
  });

  it("fails when there is a next page but no cursor", async () => {
    const { fetchPage } = pages([[[1], true, null]]);
    await expect(allPages(fetchPage)).rejects.toThrow("repeated a page");
  });
});
