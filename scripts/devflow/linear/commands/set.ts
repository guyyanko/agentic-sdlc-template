import type { Command, Ctx } from "../../core/context.ts";
import { fromFileText, readInput, readInputFile } from "../../core/files.ts";
import { knownKeys } from "../../core/key.ts";
import {
  ANSWER_MAX,
  clean,
  Failure,
  holdsKey,
  ok,
  Refusal,
  SetupRefusal,
  UsageError,
} from "../../core/output.ts";
import { fetchedHash, textHash } from "../../core/state.ts";
import { appendSection } from "../sections.ts";
import {
  beforeWrite,
  type Change,
  connect,
  issueRef,
  type LiveIssue,
  lookAtBlocker,
  notArchived,
  notDeleted,
  noteRefused,
  notRefusedBefore,
  QUEUED,
  readIssue,
  sendWrite,
  updateNow,
  writeWorkspace,
} from "../write.ts";

const FIELDS = ["state", "from", "blocked-by", "assignee", "holder", "body", "section"];

type StateWord = keyof Ctx["config"]["linear"]["states"];

/** "A", "A or B", "A, B or C". */
const either = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;

function parse(ctx: Ctx, args: string[]) {
  const ref = issueRef(args[0]);
  const fields = new Map<string, string>();
  const add: string[] = [];
  const remove: string[] = [];
  for (const arg of args.slice(1)) {
    const at = arg.indexOf("=");
    const field = arg.slice(0, at);
    if (at > 0 && FIELDS.includes(field)) {
      if (fields.has(field)) throw new UsageError(`${field} is there twice`);
      const value = arg.slice(at + 1);
      if (value === "") throw new UsageError(`${field}= needs a value`);
      fields.set(field, value);
    } else if (/^[+-]./.test(arg) && !arg.startsWith("--")) {
      (arg.startsWith("+") ? add : remove).push(arg.slice(1));
    } else throw new UsageError(`cannot set ${clean(arg, 40)}`);
  }
  if (fields.size + add.length + remove.length === 0) {
    throw new UsageError("set needs at least one change");
  }
  const lower = new Set(remove.map((name) => name.toLowerCase()));
  const both = add.find((name) => lower.has(name.toLowerCase()));
  if (both !== undefined) {
    throw new UsageError(`the label ${clean(both, 40)} is both added and removed`);
  }
  const assignee = fields.get("assignee");
  if (assignee !== undefined && assignee !== "me" && assignee !== "none") {
    throw new UsageError("assignee is me or none");
  }
  const holder = fields.get("holder");
  if (holder !== undefined && holder !== "me") throw new UsageError("holder is me");
  if (holder !== undefined && !fields.has("state")) throw new UsageError("holder needs state=");
  if (fields.has("body") && fields.has("section")) {
    throw new UsageError("body and section cannot go together");
  }
  const from = fields.get("from");
  if (from !== undefined && !fields.has("state")) throw new UsageError("from needs state=");
  const { states } = ctx.config.linear;
  const fromWords = [...new Set(from?.split(",") ?? [])].map((word) => {
    if (Object.hasOwn(states, word)) return word as StateWord;
    const allowed = Object.keys(states).join(", ");
    throw new UsageError(`from ${clean(word, 40)} is unknown; allowed: ${allowed}`);
  });
  const blocker = fields.get("blocked-by");
  return {
    ref,
    state: fields.get("state"),
    from: fromWords.map((word) => states[word]),
    blocker: blocker === undefined ? undefined : issueRef(blocker),
    assignee,
    holder,
    body: fields.get("body"),
    section: fields.get("section"),
    add: [...new Set(add)],
    remove: [...new Set(remove)],
  };
}

const NOT_ME = 'the user of this key is not in "me", so nothing was changed';

/** The new description and what it was made from, or nothing when it is not changed. */
async function describe(
  ctx: Ctx,
  issue: LiveIssue,
  body: { text: string; file: string } | undefined,
  section: string | undefined,
): Promise<{ input: { description?: string }; base?: Change["base"]; appended?: true }> {
  if (body === undefined && section === undefined) return { input: {} };
  const hash = textHash(issue.description);
  if (body !== undefined) {
    const known = fetchedHash(ctx.state, body.file, issue.id);
    if (known === null) {
      throw new Refusal(
        `run "show ${issue.identifier} body" first, then change and send the file it names`,
      );
    }
    if (known !== hash) {
      await noteRefused(ctx, issue.id, body.text, known);
      throw new Refusal(
        `the description changed in Linear since this file was fetched; run "show ${issue.identifier} body" again and redo your change in the new file`,
      );
    }
    notRefusedBefore(ctx, issue.id, body.text, known);
  }
  const description = body
    ? fromFileText(body.text, issue.description)
    : appendSection(issue.description ?? "", section as string);
  // A section carries the text from Linear with it, which readInput never saw. A key in it would
  // be kept in the queue, or be masked there and then sent in place of the text.
  if (holdsKey(description, knownKeys(ctx.env, ctx.cwd))) {
    throw new Refusal(
      `the description of ${issue.identifier} holds a Linear key or text like one; remove it in Linear`,
    );
  }
  return {
    input: { description },
    base: { kind: "description", id: issue.id, hash, ...(body ? { file: body.file } : {}) },
    ...(body === undefined ? { appended: true as const } : {}),
  };
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  set ID [state="..." [from=A[,B]]] [+label] [-label] [blocked-by=ID] [assignee=me|none]
      [body=FILE | section=FILE]
  state: a word of devflow.config.json or the name in Linear; labels: names in Linear
  from=A[,B] changes the state only when it is one of these now (words of devflow.config.json)
  holder=me (with state=): refused when someone who is not "me" holds the issue
  state, labels and assignee are changed at once or not at all, never later
  body=FILE replaces the description: FILE is the one "show ID body" wrote
  section=FILE adds a "## Name" section at its end
  Example: set ACME-14 state="In Progress" +web -db assignee=me section=plan.md`,
  async run(ctx, args) {
    const asked = parse(ctx, args);
    const { ref, blocker, assignee } = asked;
    if (blocker === ref) throw new Refusal("an issue cannot block itself");
    const body = asked.body === undefined ? undefined : readInputFile(ctx, asked.body);
    const section = asked.section === undefined ? undefined : readInput(ctx, asked.section);
    const { states } = ctx.config.linear;
    const stateName =
      asked.state !== undefined && Object.hasOwn(states, asked.state)
        ? states[asked.state as keyof typeof states]
        : asked.state;

    const { client, ids } = connect(ctx);
    await writeWorkspace(ctx, ids);
    const { plain, fromIds } = await beforeWrite(async () => {
      const stateId = stateName === undefined ? undefined : await ids.state(stateName);
      const found = await ids.labels([...asked.add, ...asked.remove]);
      const idsOf = (names: string[]) => [...new Set(names.map((n) => found.get(n) as string))];
      const added = idsOf(asked.add);
      const removed = idsOf(asked.remove);
      if (added.some((id) => removed.includes(id))) {
        throw new UsageError("a label is both added and removed");
      }
      const fromIds: string[] = [];
      for (const name of asked.from) fromIds.push(await ids.state(name));
      const plain = {
        ...(stateId === undefined ? {} : { stateId }),
        ...(added.length === 0 ? {} : { addedLabelIds: added }),
        ...(removed.length === 0 ? {} : { removedLabelIds: removed }),
      };
      return { plain, fromIds };
    });

    const done = [
      ...(stateName === undefined ? [] : [`state ${stateName}`]),
      ...asked.add.map((name) => `+${name}`),
      ...asked.remove.map((name) => `-${name}`),
      ...(assignee === undefined ? [] : [`assignee ${assignee}`]),
      ...(body === undefined ? [] : ["description replaced"]),
      ...(section === undefined ? [] : ["section added"]),
    ];
    const changes = done.length > 0;
    // Whether anything was sent or queued before the blocker: a status that is there already is not.
    let changed = changes;
    let shown = ref;
    let textWaits = false;
    let blockerWaits = false;

    // With other changes, a blocker that is gone refuses them all. Alone, the send sees it.
    if (blocker !== undefined && changes) await lookAtBlocker(client, blocker);

    // A status, a label or an assignee: a person may change it too, so it is never sent later.
    if (assignee !== undefined || Object.keys(plain).length > 0) {
      const issue = await updateNow(ctx, client, ids, async () => {
        const me = assignee === "me" ? await ids.viewer() : null;
        if (me !== null && !ctx.settings.me.includes(me.id)) {
          throw new SetupRefusal(NOT_ME);
        }
        // The issue, and everything about it that can refuse: all on one look.
        const look = async () => {
          const live = await readIssue(client, ref);
          notDeleted(live);
          notArchived(live);
          const has = live.assignee;
          if (assignee !== undefined && has !== null && !ctx.settings.me.includes(has.id)) {
            throw new Refusal(`${live.identifier} is assigned to ${clean(has.displayName, 60)}`);
          }
          if (asked.holder !== undefined && has !== null && !ctx.settings.me.includes(has.id)) {
            // With a wrong "me" everyone is another person: that is the set-up, not the issue.
            if (!ctx.settings.me.includes((await ids.viewer()).id)) throw new SetupRefusal(NOT_ME);
            throw new Refusal(
              `${live.identifier} is assigned to ${clean(has.displayName, 60)}; nothing was changed`,
            );
          }
          return live;
        };
        let live = await look();
        const change: { stateId?: string } & Record<string, unknown> = { ...plain };
        if (fromIds.length > 0) {
          let allowed = fromIds;
          if (live.state.id !== change.stateId && !allowed.includes(live.state.id)) {
            // These may be remembered ids of states that were replaced: a refusal must be about
            // the issue, so they are read afresh first.
            ids.forget();
            change.stateId = await ids.state(stateName as string);
            allowed = [];
            for (const name of asked.from) allowed.push(await ids.state(name));
            // A person may have moved or taken the issue while those were read.
            live = await look();
          }
          if (live.state.id === change.stateId) {
            delete change.stateId;
            done[0] = `already ${stateName}`;
          } else if (!allowed.includes(live.state.id)) {
            const now = clean(live.state.name, 40);
            throw new Refusal(
              `${live.identifier} is ${now}, not ${either(asked.from)}; nothing was changed`,
            );
          }
        }
        const text = await describe(ctx, live, body, section);
        const input = {
          ...change,
          ...text.input,
          ...(assignee === undefined ? {} : { assigneeId: me?.id ?? null }),
        };
        changed = Object.keys(input).length > 0;
        return {
          ref: live.identifier,
          id: live.id,
          input,
          base: text.base,
          appended: text.appended,
        };
      });
      shown = issue.identifier;
    } else if (changes) {
      const live = await beforeWrite(() => readIssue(client, ref));
      notDeleted(live);
      notArchived(live);
      const text = await describe(ctx, live, body, section);
      const sent = await sendWrite(ctx, client, ids, {
        op: "issueUpdate",
        ref,
        what: "change",
        id: live.id,
        input: text.input,
        ...(text.base === undefined ? {} : { base: text.base }),
        ...(text.appended ? { appended: true } : {}),
      });
      if (sent.status === "queued") textWaits = true;
      else shown = sent.ref;
    }

    if (blocker !== undefined) {
      try {
        const sent = await sendWrite(ctx, client, ids, {
          op: "relationCreate",
          ref: shown,
          what: `blocker ${blocker}`,
          input: { issueId: blocker, relatedIssueId: ref, type: "blocks" },
          clientId: ctx.newId(),
        });
        if (sent.status === "queued") blockerWaits = true;
        else {
          const there = (sent.returned as { existing?: boolean }).existing === true;
          done.push(`${there ? "already " : ""}blocked by ${blocker}`);
        }
      } catch (error) {
        if (!changed) throw error;
        const why = error instanceof Error ? error.message : String(error);
        throw new Failure(`${shown} was changed, but the blocker ${blocker} was not set: ${why}`);
      }
    }
    if (textWaits || (blockerWaits && done.length === 0)) return ok(ctx, shown, QUEUED);
    if (blockerWaits) {
      // Something was changed already. The rest is cut to fit, never the part about the blocker.
      const rest = `; blocker ${blocker} is queued`;
      return ctx.out(`${clean(`OK ${shown} ${done.join(", ")}`, ANSWER_MAX - rest.length)}${rest}`);
    }
    ok(ctx, shown, done.join(", "));
  },
};
