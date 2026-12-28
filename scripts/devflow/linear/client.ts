// The one way this tool talks to Linear. Every way a call can fail becomes a LinearError with a
// kind that says whether a write may have happened. The key stays inside a closure.
import { redact } from "../core/output.ts";

export type LinearClient = {
  query<T>(doc: string, vars?: object): Promise<T>;
  mutate<T>(doc: string, vars?: object): Promise<T>;
};

export type ClientOptions = { key: string; url: string; timeoutMs: number; maxWaitSec: number };

export type LinearErrorKind =
  "unreachable" | "uncertain" | "rate_limited" | "auth" | "forbidden" | "rejected";

export const LINEAR_URL = "https://api.linear.app/graphql";

export class LinearError extends Error {
  override name = "LinearError" as const;
  kind: LinearErrorKind;
  retryAfterSec?: number;

  constructor(kind: LinearErrorKind, message: string, retryAfterSec?: number) {
    super(message);
    this.kind = kind;
    if (retryAfterSec !== undefined) this.retryAfterSec = retryAfterSec;
  }
}

/** The request surely never left this computer: no name, no route, or nothing listening. */
const NEVER_SENT = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

type Failed = { error: LinearError };

/** The network code of a failed fetch; for several attempts, only when all of them never left. */
function networkCode(e: unknown): string | null {
  const cause = (e as { cause?: unknown }).cause as
    | { code?: unknown; errors?: { code?: unknown }[] }
    | undefined;
  const codes = (cause?.errors ?? [cause]).map((c) => String(c?.code ?? ""));
  return codes.length > 0 && codes.every((c) => NEVER_SENT.has(c)) ? (codes[0] as string) : null;
}

// Format characters (bidirectional controls, zero-width characters, tags) and other invisibles.
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
// biome-ignore-start lint/suspicious/noControlCharactersInRegex: removing them is the point
// Colour and cursor codes, window titles and other escape sequences.
const ANSI =
  /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]/g;
const CONTROLS = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;
// biome-ignore-end lint/suspicious/noControlCharactersInRegex: removing them is the point

/**
 * Remote text as one clean line of at most `max` characters. The key, and anything shaped like a
 * Linear key, is taken out before the cleaning, which would part a broken or swallowed one for
 * good, and again after it, and before the cut, so no half of it stays.
 */
export function oneLine(text: string, max: number, key = ""): string {
  let line = redact(text, key).replace(INVISIBLE, "").replace(ANSI, " ").replace(CONTROLS, " ");
  line = line.trim();
  line = redact(line, key);
  const chars = Array.from(line);
  return chars.length <= max ? line : `${chars.slice(0, max - 1).join("")}…`;
}

/** `Retry-After` in whole seconds, or null when it is missing or not a plain number. */
function retryAfter(header: string | null): number | null {
  const text = header?.trim() ?? "";
  return /^\d{1,9}(\.\d+)?$/.test(text) ? Math.ceil(Number(text)) : null;
}

/** "AUTHENTICATION_ERROR" and "authentication error" are the same word. */
const word = (value: unknown): string =>
  typeof value === "string" ? value.toLowerCase().replaceAll("_", " ") : "";

type Body = { data?: unknown; errors?: unknown };

type RemoteError = {
  message?: unknown;
  extensions?: { type?: unknown; code?: unknown; userPresentableMessage?: unknown };
};

const UNSURE = new Set([
  "internal error",
  "internal server error",
  "network error",
  "lock timeout",
]);

export function createClient(o: ClientOptions): LinearClient {
  const { key, url, timeoutMs, maxWaitSec } = o;

  async function once<T>(body: string, writes: boolean): Promise<{ data: T } | Failed> {
    const maybe = writes ? "; a change may have been made" : "";
    const fail = (kind: LinearErrorKind, message: string): Failed => ({
      error: new LinearError(kind, message),
    });
    const unsure = (what: string): Failed => fail("uncertain", `${what}${maybe}`);

    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/json", Authorization: key },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (e) {
      // Never pass the cause on: the text of a fetch error can hold a header.
      const code = networkCode(e);
      if (code !== null) return fail("unreachable", `Linear cannot be reached (${code})`);
      if ((e as Error).name === "TimeoutError") {
        return unsure(`Linear gave no answer within ${timeoutMs / 1000} seconds`);
      }
      return unsure("the connection to Linear broke");
    }

    if (res.status >= 300 && res.status < 400) {
      return unsure(`Linear answered with a redirect (HTTP ${res.status}), which is not followed`);
    }

    let json: Body | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object") json = parsed as Body;
    } catch {
      // an unreadable answer is judged by its status below
    }
    const errors = (Array.isArray(json?.errors) ? json.errors : []) as RemoteError[];
    const first = errors[0];
    const type = word(first?.extensions?.type);
    const code = word(first?.extensions?.code);
    const is = (w: string) => type === w || code === w;

    if (
      res.status === 429 ||
      errors.some((e) => word(e?.extensions?.code) === "ratelimited") ||
      is("ratelimited")
    ) {
      const sec = retryAfter(res.headers.get("retry-after"));
      const when = sec === null ? "later" : `in ${sec} seconds`;
      return {
        error: new LinearError(
          "rate_limited",
          `Linear says there were too many requests; nothing was changed; try again ${when}`,
          sec ?? undefined,
        ),
      };
    }
    if (res.status >= 500) return unsure(`Linear failed (HTTP ${res.status})`);

    // The first of the two that says something.
    const reason = [first?.extensions?.userPresentableMessage, first?.message]
      .map((value) => (typeof value === "string" ? oneLine(value, 160, key) : ""))
      .find((value) => value !== "");
    const said = first ? (reason ?? "no reason given") : `HTTP ${res.status}`;
    if (res.status === 401 || is("authentication error")) {
      return fail("auth", `Linear does not accept the key: ${said}`);
    }
    if (is("forbidden")) return fail("forbidden", `this key may not do that: ${said}`);
    if (UNSURE.has(type) || UNSURE.has(code)) return unsure(`Linear failed: ${said}`);
    if (res.status === 403) return fail("forbidden", `this key may not do that: ${said}`);
    if (errors.length > 0) return fail("rejected", `Linear refused: ${said}`);
    // Something is wrong, but not in a shape that says what.
    if (json?.errors !== undefined && json.errors !== null && !Array.isArray(json.errors)) {
      return unsure(`Linear reported an error that cannot be read (HTTP ${res.status})`);
    }
    if (json === null) return unsure(`Linear's answer could not be read (HTTP ${res.status})`);
    if (!res.ok) return fail("rejected", `Linear refused: ${said}`);
    if (json.data === null || typeof json.data !== "object") {
      return unsure("Linear's answer holds no data");
    }
    return { data: json.data as T };
  }

  async function send<T>(doc: string, vars: object | undefined, writes: boolean): Promise<T> {
    // A key that cannot be a header would make fetch fail with the key in its message.
    if (!/^[\x21-\x7e]+$/.test(key)) {
      throw new LinearError("auth", "the key must be one line of visible characters");
    }
    const operationName = /^\s*(?:query|mutation)\s+([_A-Za-z]\w*)/m.exec(doc)?.[1];
    if (operationName === undefined) throw new Error("the GraphQL text names no operation");
    const body = JSON.stringify({ query: doc, variables: vars ?? {}, operationName });

    let answer = await once<T>(body, writes);
    const wait = "error" in answer ? answer.error.retryAfterSec : undefined;
    // Only a rate limit names a wait. Nothing was written then, so one more try is safe.
    if (wait !== undefined && wait <= maxWaitSec) {
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      answer = await once<T>(body, writes);
    }
    if ("error" in answer) throw answer.error;
    return answer.data;
  }

  return {
    query: (doc, vars) => send(doc, vars, false),
    mutate: (doc, vars) => send(doc, vars, true),
  };
}

export async function allPages<T>(
  fetchPage: (
    after: string | null,
  ) => Promise<{ nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }>,
): Promise<T[]> {
  const all: T[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  for (;;) {
    const page: { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } =
      await fetchPage(after);
    all.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return all;
    after = page.pageInfo.endCursor;
    if (after === null || seen.has(after)) {
      throw new LinearError("uncertain", "Linear repeated a page, so the list cannot be read");
    }
    seen.add(after);
  }
}
