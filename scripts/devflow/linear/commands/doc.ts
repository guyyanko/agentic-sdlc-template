// `devflow linear doc`: fetch a document into a file, and store a file as a document without
// writing over a change that somebody else made.
import { readFileSync } from "node:fs";
import type { Command, Ctx } from "../../core/context.ts";
import { fromFileText, readInputFile, toFileText, writeOutput } from "../../core/files.ts";
import { knownKeys } from "../../core/key.ts";
import { clean, holdsKey, ok, Refusal, UsageError } from "../../core/output.ts";
import { fetchedHash, rememberFetched, textHash } from "../../core/state.ts";
import type { LinearClient } from "../client.ts";
import type { Ids } from "../ids.ts";
import {
  beforeWrite,
  connect,
  type Doc,
  documentsTitled,
  issueRef,
  notDeleted,
  noteRefused,
  notRefusedBefore,
  QUEUED,
  readIssue,
  sendWrite,
  writeWorkspace,
} from "../write.ts";
import { checkName } from "./project.ts";

type Parent = { projectId?: string; issueId?: string };

/** An issue id or a UUID is an issue; anything else is the name of a project. */
function asIssue(where: string): string | null {
  try {
    return issueRef(where);
  } catch {
    return null;
  }
}

/** `toChange`: something will be stored there, so a deleted issue is refused. */
async function parentOf(
  client: LinearClient,
  ids: Ids,
  where: string,
  toChange = false,
): Promise<Parent> {
  const issue = asIssue(where);
  if (issue === null) return { projectId: await ids.project(where) };
  const live = await readIssue(client, issue);
  if (toChange) notDeleted(live);
  return { issueId: live.id };
}

/** The one document of that title, or null when there is none. */
async function theDocument(
  client: LinearClient,
  parent: Parent,
  where: string,
  title: string,
): Promise<Doc | null> {
  const found = await documentsTitled(client, parent, title);
  if (found.length > 1) {
    throw new Refusal(
      `there are ${found.length} documents titled "${clean(title, 60)}" on ${clean(where, 40)}; rename one in Linear`,
    );
  }
  return found[0] ?? null;
}

async function get(ctx: Ctx, where: string, title: string, file: string): Promise<void> {
  const { client, ids } = connect(ctx);
  const parent = await parentOf(client, ids, where);
  const document = await theDocument(client, parent, where, title);
  if (document === null) {
    throw new Refusal(`no document "${clean(title, 60)}" on ${clean(where, 40)}`);
  }
  const content = document.content ?? "";
  const text = toFileText(content);
  const saved = writeOutput(ctx, file, text);
  // A file that differs from the text must not pass the "unchanged" check of a later put,
  // or "[key]" would replace what the document really holds.
  if (readFileSync(saved, "utf8") !== text) {
    ctx.err("note: a key-like text is [key] in the file, so it cannot replace the document");
  } else {
    await ctx.state.lock("fetched", async () =>
      rememberFetched(ctx.state, saved, document.id, content),
    );
  }
  const count = Array.from(content).length;
  ok(ctx, `"${clean(title, 60)}"`, `saved to ${clean(file, 90)} (${count} characters)`);
}

async function put(ctx: Ctx, where: string, title: string, file: string): Promise<void> {
  checkName(ctx, "title", title);
  const { text, file: source } = readInputFile(ctx, file);
  const { client, ids } = connect(ctx);
  await writeWorkspace(ctx, ids);
  const { parent, document } = await beforeWrite(async () => {
    const parent = await parentOf(client, ids, where, true);
    return { parent, document: await theDocument(client, parent, where, title) };
  });
  const ref = `"${clean(title, 60)}"`;
  let id: string;
  let hash: string;
  // A new document gets the file as it is.
  const content = document === null ? text : fromFileText(text, document.content);
  if (document === null) {
    id = ctx.newId();
    // Nothing was read; this only says which record the returned text belongs to.
    hash = textHash("");
  } else {
    // "doc get" does not count such a text as fetched, so advising it would lead in a circle.
    const live = document.content ?? "";
    if (holdsKey(live, knownKeys(ctx.env, ctx.cwd))) {
      throw new Refusal(`${ref} holds a Linear key or text like one; remove it in Linear`);
    }
    const known = fetchedHash(ctx.state, source, document.id);
    if (known === null) {
      throw new Refusal(
        `${ref} was not fetched into this file; run "doc get" into a new file, then change and put that file`,
      );
    }
    if (known !== textHash(document.content)) {
      await noteRefused(ctx, document.id, content, known);
      throw new Refusal(
        `${ref} changed in Linear since this file was fetched; run "doc get" into a new file and redo your change there`,
      );
    }
    notRefusedBefore(ctx, document.id, content, known);
    id = document.id;
    hash = known;
  }
  const base = { kind: "document" as const, id, hash, file: source };
  const sent = await sendWrite(
    ctx,
    client,
    ids,
    document === null
      ? {
          op: "documentCreate",
          ref,
          what: "new document",
          input: { title, content, ...parent },
          clientId: id,
          base,
        }
      : { op: "documentUpdate", ref, what: "document", id, input: { content }, base },
  );
  if (sent.status === "queued") return ok(ctx, ref, QUEUED);
  const count = Array.from(content).length;
  ok(ctx, ref, `${document === null ? "created" : "updated"} (${count} characters)`);
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  doc get|put PROJECT|ID "TITLE" FILE
  get saves the document to FILE, which must be a new file
  put creates the document, or replaces it: only from the file that get saved
  PROJECT: its exact name; ID: an issue id such as ACME-12, or an issue UUID
  Example: doc get Harbor "Release notes" notes.md`,
  async run(ctx, args) {
    const [action, where, title, file, ...more] = args;
    if ((action !== "get" && action !== "put") || file === undefined || more.length > 0) {
      throw new UsageError('doc takes get or put, then PROJECT or ID, "TITLE" and FILE');
    }
    const run = action === "get" ? get : put;
    await run(ctx, where as string, title as string, file);
  },
};
