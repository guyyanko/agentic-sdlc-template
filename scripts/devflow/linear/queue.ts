// The queue of writes that have not reached Linear yet: the file "queue", in the order the writes
// were asked for. What cannot be sent in the end moves to the file "rejected".
import type { Ctx, JsonStore } from "../core/context.ts";
import { answer, clean, Failure, Refusal } from "../core/output.ts";
import { LinearError } from "./client.ts";
import { writableWorkspace } from "./workspace.ts";
// write.ts and this file use each other, only inside functions.
import {
  type Change,
  connect,
  deliver,
  noteRefusedWrite,
  recordText,
  usesRememberedIds,
} from "./write.ts";

/** A write as it is kept. `attempted` says that it may have reached Linear already. */
export type Entry = Change & { entry: string; workspace: string; attempted: boolean };
export type Rejected = Entry & { why: string; at: string };

export const QUEUE_LOCK = "queue";
const REJECTED_KEPT = 100;

export const queued = (store: JsonStore): Entry[] => store.read<Entry[]>("queue") ?? [];

export function append(store: JsonStore, entry: Entry): void {
  store.write("queue", [...queued(store), entry]);
}

export function remove(store: JsonStore, entry: Entry): void {
  const rest = queued(store).filter((e) => e.entry !== entry.entry);
  store.write("queue", rest);
}

export function setAttempted(store: JsonStore, entry: Entry, attempted: boolean): void {
  const all = queued(store).map((e) => (e.entry === entry.entry ? { ...e, attempted } : e));
  store.write("queue", all);
}

function reject(ctx: Ctx, entry: Entry, why: string): void {
  const before = ctx.state.read<Rejected[]>("rejected") ?? [];
  const next = [...before, { ...entry, why, at: ctx.now().toISOString() }];
  ctx.state.write("rejected", next.slice(-REJECTED_KEPT));
}

const changes = (n: number) => (n === 1 ? "1 waiting change" : `${n} waiting changes`);

/** Send what waits, in order. Never throws for a Linear that cannot be reached. */
export async function flushQueue(ctx: Ctx): Promise<void> {
  if (queued(ctx.state).length === 0) return;
  const note = (text: string) => ctx.err(answer(text));
  let locked = false;
  try {
    await ctx.state.lock(QUEUE_LOCK, async () => {
      locked = true;
      await flushLocked(ctx, note);
    });
  } catch (error) {
    // Another command holds the lock: it is the one sending. A missing key: the command says so.
    if (!(error instanceof Refusal) && (locked || !(error instanceof Failure))) throw error;
    note(`${changes(queued(ctx.state).length)} not sent: ${error.message}`);
  }
}

async function flushLocked(ctx: Ctx, note: (text: string) => void): Promise<void> {
  if (queued(ctx.state).length === 0) return;
  const { client, ids } = connect(ctx);
  // Null when the key opens another workspace than the settings name: then nothing is its own.
  let workspace: string | null;
  try {
    // Read live, so that another workspace's key is noticed before anything is sent.
    const opened = await ids.workspace();
    const named = ctx.config.linear.workspace;
    // With no name at all nothing can be sent, and the note says why.
    if (named === undefined) writableWorkspace(opened.urlKey, named);
    workspace = opened.urlKey === named ? opened.id : null;
  } catch (error) {
    if (!(error instanceof LinearError) && !(error instanceof Refusal)) throw error;
    note(`${changes(queued(ctx.state).length)} not sent: ${error.message}`);
    return;
  }

  const all = queued(ctx.state);
  const mine = all.filter((e) => e.workspace === workspace);
  const others = all.length - mine.length;
  if (others > 0) note(`${changes(others)} for another workspace, left alone`);

  let sent = 0;
  for (const [i, entry] of mine.entries()) {
    // Marked before it is sent: a process that stops here leaves an entry that is looked up.
    setAttempted(ctx.state, entry, true);
    const result = await deliver(client, entry);
    if (result.status === "done") {
      remove(ctx.state, entry);
      if (result.rejected && usesRememberedIds(entry)) ids.forget();
      sent += 1;
      await recordText(ctx, entry, result.returned);
      const made = (result.returned as { identifier?: string } | null)?.identifier;
      if (entry.op === "issueCreate" && made) note(`${entry.ref} is now ${made}`);
    } else if (result.status === "refused") {
      reject(ctx, entry, result.error.message);
      remove(ctx.state, entry);
      if (result.rejected && usesRememberedIds(entry)) ids.forget();
      note(`not sent, kept in "rejected": ${entry.what} (${entry.ref}): ${result.error.message}`);
      await noteRefusedWrite(ctx, entry, result.error);
    } else {
      setAttempted(ctx.state, entry, result.status === "keep" && result.maybeWritten);
      // Which one holds up the rest, and the real reason: Linear may well be reachable.
      const held = `${clean(entry.what, 30)} (${entry.ref})`;
      note(`${changes(mine.length - i)} still waiting behind ${held}: ${result.error.message}`);
      break;
    }
  }
  if (sent > 0) note(`sent ${changes(sent)}`);
}
