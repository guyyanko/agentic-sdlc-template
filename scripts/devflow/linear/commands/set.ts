import type { Command, Ctx } from "../../core/context.ts";
import { readInput, readInputFile } from "../../core/files.ts";
import { knownKeys } from "../../core/key.ts";
import { clean, Failure, hasKeyShape, ok, Refusal, UsageError } from "../../core/output.ts";
import { fetchedHash, textHash } from "../../core/state.ts";
import { appendSection } from "../sections.ts";
import {
  beforeWrite,
  type Change,
  connect,
  issueRef,
  type LiveIssue,
  noteRefused,
  notRefusedBefore,
  QUEUED,
  readIssue,
  sendWrite,
  updateNow,
  writeWorkspace,
} from "../write.ts";

const FIELDS = ["state", "blocked-by", "assignee", "body", "section"];

function parse(args: string[]) {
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
  if (fields.has("body") && fields.has("section")) {
    throw new UsageError("body and section cannot go together");
  }
  const blocker = fields.get("blocked-by");
  return {
    ref,
    state: fields.get("state"),
    blocker: blocker === undefined ? undefined : issueRef(blocker),
    assignee,
    body: fields.get("body"),
    section: fields.get("section"),
    add: [...new Set(add)],
    remove: [...new Set(remove)],
  };
}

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
  const description = body?.text ?? appendSection(issue.description ?? "", section as string);
  // A section carries the text from Linear with it, which readInput never saw. A key in it would
  // be kept in the queue, or be masked there and then sent in place of the text.
  const keys = knownKeys(ctx.env, ctx.cwd);
  if (hasKeyShape(description) || keys.some((key) => description.includes(key))) {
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
  usage: `  set ID [state="..."] [+label] [-label] [blocked-by=ID] [assignee=me|none]
      [body=FILE | section=FILE]
  state: a word of devflow.config.json or the name in Linear; labels: names in Linear
  body=FILE replaces the description: FILE is the one "show ID body" wrote
  section=FILE adds a "## Name" section at its end
  Example: set ACME-14 state="In Progress" +web -db assignee=me section=plan.md`,
  async run(ctx, args) {
    const asked = parse(args);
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
    const plain = await beforeWrite(async () => {
      const stateId = stateName === undefined ? undefined : await ids.state(stateName);
      const found = await ids.labels([...asked.add, ...asked.remove]);
      const idsOf = (names: string[]) => [...new Set(names.map((n) => found.get(n) as string))];
      const added = idsOf(asked.add);
      const removed = idsOf(asked.remove);
      if (added.some((id) => removed.includes(id))) {
        throw new UsageError("a label is both added and removed");
      }
      return {
        ...(stateId === undefined ? {} : { stateId }),
        ...(added.length === 0 ? {} : { addedLabelIds: added }),
        ...(removed.length === 0 ? {} : { removedLabelIds: removed }),
      };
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
    let shown = ref;
    let waits = false;

    if (assignee !== undefined) {
      const issue = await updateNow(ctx, client, ids, async () => {
        const me = assignee === "me" ? await ids.viewer() : null;
        if (me !== null && !ctx.settings.me.includes(me.id)) {
          throw new Refusal('the user of this key is not in "me", so nothing was changed');
        }
        const live = await readIssue(client, ref);
        const has = live.assignee;
        if (has !== null && !ctx.settings.me.includes(has.id)) {
          throw new Refusal(`${live.identifier} is assigned to ${clean(has.displayName, 60)}`);
        }
        const text = await describe(ctx, live, body, section);
        return {
          ref: live.identifier,
          id: live.id,
          input: { ...plain, ...text.input, assigneeId: me?.id ?? null },
          base: text.base,
          appended: text.appended,
        };
      });
      shown = issue.identifier;
    } else if (changes) {
      let id = ref;
      let text: Awaited<ReturnType<typeof describe>> = { input: {} };
      if (body !== undefined || section !== undefined) {
        const live = await beforeWrite(() => readIssue(client, ref));
        id = live.id;
        text = await describe(ctx, live, body, section);
      }
      const sent = await sendWrite(ctx, client, ids, {
        op: "issueUpdate",
        ref,
        what: "change",
        id,
        input: { ...plain, ...text.input },
        ...(text.base === undefined ? {} : { base: text.base }),
        ...(text.appended ? { appended: true } : {}),
      });
      if (sent.status === "queued") waits = true;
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
        if (sent.status === "queued") waits = true;
        else {
          const there = (sent.returned as { existing?: boolean }).existing === true;
          done.push(`${there ? "already " : ""}blocked by ${blocker}`);
        }
      } catch (error) {
        if (!changes) throw error;
        const why = error instanceof Error ? error.message : String(error);
        throw new Failure(`${shown} was changed, but the blocker ${blocker} was not set: ${why}`);
      }
    }
    if (waits) return ok(ctx, shown, QUEUED);
    ok(ctx, shown, done.join(", "));
  },
};
