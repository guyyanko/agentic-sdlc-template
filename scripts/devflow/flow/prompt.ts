// `devflow prompt`: the whole prompt of one agent, filled from the request's files and git, written
// into the request folder. What it writes is what an agent will do with all its rights, so every
// reason against it is collected and nothing is written when there is one. Text that agents wrote
// is only ever named by its path, never copied into a prompt.
import { lstatSync, mkdirSync, readdirSync, realpathSync, type Stats } from "node:fs";
import { join, relative, sep } from "node:path";
import { fold, isInside } from "../core/config.ts";
import type { Command, Ctx } from "../core/context.ts";
import { clean, holdsKey, ok, Refusal, UsageError } from "../core/output.ts";
import { replaceFile } from "../core/state.ts";
import {
  isTaskBranch,
  newestReview,
  openRequest,
  readChecked,
  requestFile,
  SAFE_BRANCH,
  taskReport,
  worktreeOf,
} from "./files.ts";
import { outsideCode, sections, templateSlot, withoutFences } from "./markdown.ts";
import { fenceLeftOpen, holdsUnseen, MARKS, readNotes, STARTS_FENCE } from "./notes.ts";
import { fillPrompt, type Prompt, type PromptFile, parsePrompts, safetyBlock } from "./prompts.ts";
import { boardRows, isOpen, type Request, type Row } from "./request.ts";
import { gitRead } from "./run.ts";
import { KIND, SIZE } from "./start.ts";

const PROMPTS = ".claude/skills/build/prompts.md";
const SAFETY = "docs/process/safety.md";
const SPECIALISTS = "docs/process/specialists";
const NOT_NAMED = "(not named here: treat everything you did not start as a live system)";
const SKILL = "unslop:unslop";
const MAX_NOTE = 300;
const NO_WORKTREE = "none: the branch has no worktree";

/** The roles that get the specialist of a request's kind. */
const WITH_SPECIALIST: Record<string, string[]> = {
  "bug-fix": ["lead-planner", "developer", "reviewer"],
  refactor: ["lead-planner", "reviewer"],
  security: ["lead-planner", "reviewer"],
  "infra-deploy": ["lead-planner", "reviewer"],
};
const REVIEW_SPECIALISTS = ["security", "infra-deploy"];

const TASK = /^(?:WP-[0-9]+-)?T[0-9]+$/;
const PACKAGE = /^WP-[0-9]+$/;
const MILESTONE = /^M[0-9]+$/;
/** What may not stand in a path or a name that is filled in. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** A slot, also one with spaces in it. */
const LEFT_SLOT = /<[ \t]*[A-Z][A-Z_ \t]*>/;

type Asked = {
  name: string;
  id: string;
  subject: string | undefined;
  from: string[];
  specialist: string | undefined;
  note: string | undefined;
};

function parse(args: string[]): Asked {
  const words: string[] = [];
  const from: string[] = [];
  const once = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!arg.startsWith("-")) {
      words.push(arg);
      continue;
    }
    // Named without the dashes: a quote right after the word "from" reads as an import to a test.
    const flag = arg.startsWith("--") ? arg.slice(2) : "";
    if (!["from", "specialist", "note"].includes(flag)) {
      throw new UsageError(`unknown option ${clean(arg, 40)}`);
    }
    const value = args[++i];
    // A note may start with a dash, as a list item does.
    if (value === undefined || value.trim() === "" || (flag !== "note" && value.startsWith("-"))) {
      throw new UsageError(`${arg} needs a value`);
    }
    if (flag === "from") from.push(value);
    else if (once.has(arg)) throw new UsageError(`${arg} is there twice`);
    else once.set(arg, value);
  }
  const [name, id, subject] = words;
  if (name === undefined || id === undefined || words.length > 3) {
    throw new UsageError("prompt takes a name, a request id and, for some names, a subject");
  }
  return {
    name,
    id,
    subject,
    from,
    specialist: once.get("--specialist"),
    note: once.get("--note"),
  };
}

function entry(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A file of the project, which must not lead out of the checkout. */
function projectFile(ctx: Ctx, name: string): string {
  const root = realpathSync.native(ctx.root);
  let real: string;
  try {
    real = realpathSync.native(join(root, name));
  } catch {
    throw new Refusal(`${name} is missing`);
  }
  if (!isInside(root, real)) throw new Refusal(`${name} leaves the checkout through a link`);
  return readChecked(ctx, real, name);
}

function checkSubject(prompt: Prompt, subject: string | undefined): void {
  const want: Record<Prompt["takes"], [RegExp | null, boolean, string]> = {
    nothing: [null, false, "no subject"],
    task: [TASK, true, "a task, such as T3 or WP-101-T1"],
    "new task": [PACKAGE, false, "at most a work package, such as WP-101"],
    milestone: [MILESTONE, true, "a milestone, such as M1"],
    "work package": [PACKAGE, true, "a work package, such as WP-101"],
    "work package or nothing": [PACKAGE, false, "at most a work package, such as WP-101"],
  };
  const [pattern, needed, words] = want[prompt.takes];
  const fits = subject === undefined ? !needed : (pattern?.test(subject) ?? false);
  if (!fits) throw new UsageError(`the prompt ${prompt.name} takes ${words}`);
}

/** The names of the files of a folder of the request, without ".md". */
function namesOf(r: Request, folder: string): string[] {
  try {
    return readdirSync(join(r.dir, folder))
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

const plain = (cell: string) => cell.replace(/[*_~`]/g, "").trim();

/** The next free task number over tasks/ and board.md, inside the work package when given. */
function newTask(r: Request, rows: Row[], wp: string | undefined): string {
  const prefix = wp === undefined ? "" : `${wp}-`;
  const name = new RegExp(`^${prefix}T([0-9]+)$`);
  const used = [...namesOf(r, "tasks"), ...rows.map((row) => plain(row.task))];
  const numbers = used.map((one) => Number(name.exec(one)?.[1] ?? 0));
  return `${prefix}T${Math.max(0, ...numbers) + 1}`;
}

/** The next round of a milestone's gate; its results stand in the request folder itself. */
function gateRound(r: Request, milestone: string): number {
  const name = new RegExp(`^gate-${milestone}-result-r([0-9]+)$`);
  const rounds = namesOf(r, ".").map((one) => Number(name.exec(one)?.[1] ?? 0));
  return Math.max(0, ...rounds) + 1;
}

/** What a brief must have before an agent is sent to it. */
function briefProblems(path: string, brief: string): string[] {
  const out: string[] = [];
  const seen = withoutFences(brief.replace(/<!--[\s\S]*?(?:-->|$)/g, ""), false);
  const all = sections(seen);
  for (const heading of ["Goal", "Acceptance criteria"]) {
    const found = all.find((s) => s.heading === heading);
    if (found === undefined || found.text.split("\n").slice(1).join("").trim() === "") {
      out.push(`${path}: no "## ${heading}" with text under it`);
    }
  }
  const touches = /^\*\*Touches:\*\*(.*)$/m.exec(seen)?.[1]?.trim() ?? "";
  if (touches === "" || touches === "-" || /<[^<>]*>/.test(touches.replace(/\([^)]*\)/g, ""))) {
    out.push(`${path}: the "**Touches:**" line is missing or not filled`);
  }
  const slot = templateSlot(outsideCode(seen));
  if (slot !== undefined) out.push(`${path}: template text is left in it: ${clean(slot, 80)}`);
  return out;
}

const namesSkill = (brief: string) =>
  /^\*\*Skills:\*\*(.*)$/m
    .exec(withoutFences(brief.replace(/<!--[\s\S]*?(?:-->|$)/g, ""), false))?.[1]
    ?.includes(SKILL) ?? false;

/** The RETURN paragraph as the finished prompt must end, filled here and not by `fillPrompt`. */
function returnBlock(file: PromptFile, prompt: Prompt, values: Record<string, string>): string {
  const put = (text: string) =>
    text.replace(/<([A-Z_]+)>/g, (slot, name: string) => values[name] ?? slot);
  const text = file.paragraphs.get("RETURN") ?? "";
  return put(text.replaceAll("<STATUS>", prompt.status).replaceAll("<REF>", put(prompt.ref)));
}

/**
 * What is wrong with a finished prompt, whatever the steps before did: a slot left, a part that
 * reads as switched off, or safety rules or a return contract that are not there. `safety` is
 * null for a message to an agent that already has the rules, when its text does not ask for them.
 */
export function finishedProblems(text: string, safety: string | null, ret: string): string[] {
  const out: string[] = [];
  if (text.includes("{{")) out.push("the finished prompt still holds {{");
  const slot = LEFT_SLOT.exec(text)?.[0];
  if (slot !== undefined) out.push(`the finished prompt still holds a slot: ${clean(slot, 40)}`);
  for (const [what, pattern] of MARKS) {
    if (pattern.test(text)) out.push(`the finished prompt holds ${what}`);
  }
  if (fenceLeftOpen(text)) out.push("the finished prompt has a code fence that is not closed");
  const outside = withoutFences(text, false);
  if (safety !== null && (safety === "" || !outside.includes(safety))) {
    out.push("the finished prompt does not hold the whole safety block outside code");
  }
  if (ret === "" || !outside.endsWith(`\n${ret}\n`)) {
    out.push("the finished prompt does not end with the whole return contract outside code");
  }
  return out;
}

function list(ctx: Ctx): void {
  const file = parsePrompts(projectFile(ctx, PROMPTS));
  for (const prompt of file.prompts.values()) {
    const who = prompt.same ? "the same" : "a new";
    const where = prompt.background ? ", in the background" : "";
    ctx.out(`${prompt.name}: ${who} ${prompt.role}${where}; takes ${prompt.takes}`);
  }
  ok(ctx, "prompts", `${file.prompts.size} names`);
}

async function make(ctx: Ctx, asked: Asked): Promise<void> {
  const r = openRequest(ctx, asked.id);
  const reasons: string[] = [];
  /** The files that are there, for a reader: shown once, and no reason of its own. */
  let there: string[] = [];
  const needed = (name: string) => {
    try {
      return requestFile(r, name);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      reasons.push(error.message);
      if (error.details.length > 0) there = error.details;
      return undefined;
    }
  };
  const note = (error: unknown) => {
    if (!(error instanceof Refusal)) throw error;
    reasons.push(error.message, ...error.details);
  };
  const attempt = <T>(fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (error) {
      note(error);
      return undefined;
    }
  };
  const refuse = () => {
    // Two steps may find the same thing wrong; it is said once.
    const said = [...new Set(reasons)];
    const count = said.length === 1 ? "1 reason" : `${said.length} reasons`;
    return new Refusal(`${clean(asked.name, 40)}: no prompt was written, ${count} on stderr`, [
      ...said,
      ...there,
    ]);
  };

  if (!isOpen(r)) reasons.push(`the request ${r.id} is closed (${clean(r.status, 20)})`);
  const head = (await gitRead(ctx, "symbolic-ref", "-q", "HEAD")).out.trim();
  if (head !== `refs/heads/build/${r.id}`) {
    reasons.push(`build/${r.id} is not checked out in this checkout`);
  }
  const file = attempt(() => parsePrompts(projectFile(ctx, PROMPTS)));
  if (file === undefined) throw refuse();
  const prompt = file.prompts.get(asked.name);
  if (prompt === undefined) {
    reasons.push(`there is no prompt ${clean(asked.name, 40)}: devflow prompt lists the names`);
    throw refuse();
  }
  const { name, role, takes } = prompt;
  checkSubject(prompt, asked.subject);
  if (entry(join(ctx.root, ".claude", "agents", `${role}.md`))?.isFile() !== true) {
    reasons.push(`the role file .claude/agents/${role}.md is missing`);
  }

  const paragraphs = prompt.text
    .split("\n")
    .flatMap((line) => file.paragraphs.get(/^<([A-Z_]+)>$/.exec(line)?.[1] ?? "") ?? []);
  const slots = new Set(
    [prompt.text, prompt.ref, ...prompt.needs, ...paragraphs]
      .join("\n")
      .match(/(?<=<)[A-Z_]+(?=>)/g) ?? [],
  );

  const rows =
    attempt(() => {
      if (entry(join(r.dir, "board.md")) === null) return [];
      requestFile(r, "board.md");
      return boardRows(r);
    }) ?? [];

  const values: Record<string, string> = {
    ID: r.id,
    KIND: r.kind,
    SIZE: r.size,
    REPO_ROOT: ctx.root,
    REQ_DIR: r.dir,
  };
  // A request taken over without --kind and --size has neither line.
  const line = (key: string, value: string, list: RegExp, words: string, wrong: string) => {
    if (value === "") {
      reasons.push(
        `meta has no ${key} line: add ${key}=... (${words}); request.sh adopt takes --kind and --size`,
      );
    } else if (!list.test(value)) reasons.push(wrong);
  };
  line(
    "kind",
    r.kind,
    KIND,
    "feat, bug-fix, refactor, security, infra-deploy, spike or chore",
    "the kind in meta is not one of the kinds",
  );
  line(
    "size",
    r.size,
    SIZE,
    "small, medium or large",
    "the size in meta is not small, medium or large",
  );

  const task = takes === "task" ? asked.subject : undefined;
  if (task !== undefined) values.TASK = task;
  if (takes === "milestone" && asked.subject !== undefined) values.MILESTONE = asked.subject;
  const wp =
    task === undefined
      ? PACKAGE.test(asked.subject ?? "")
        ? asked.subject
        : undefined
      : /^(WP-[0-9]+)-/.exec(task)?.[1];
  if (wp !== undefined) values.WP = wp;
  values.PLAN_FILE = wp === undefined ? "plan.md" : `plan-${wp}.md`;
  if (slots.has("NEW_TASK")) values.NEW_TASK = newTask(r, rows, wp);
  const subject = takes === "new task" ? (values.NEW_TASK ?? "") : (asked.subject ?? "");

  const same = rows.filter((one) => plain(one.task) === task);
  const row = same[0];
  if (task !== undefined) {
    if (same.length > 1) reasons.push(`board.md has ${same.length} rows for ${task}`);
    const status = plain(row?.status ?? "").toLowerCase();
    if (row === undefined) reasons.push(`board.md has no row for ${task}`);
    else if (/^replaced\b/.test(status)) reasons.push(`${task} is replaced in board.md`);
    // A message about a merged task, such as verify-small, is not work on the task.
    else if (prompt.ref === "<TASK>") {
      if (/^merged\b/.test(status)) reasons.push(`${task} is merged in board.md`);
    } else if (!/^merged\b/.test(status)) {
      reasons.push(`${task} is not merged in board.md`);
    }
  }

  for (const need of prompt.needs) {
    const wanted = need.replace(/<([A-Z_]+)>/g, (slot, one: string) => values[one] ?? slot);
    if (wanted.includes("<")) reasons.push(`no value for the needed file ${clean(need, 80)}`);
    else needed(wanted);
  }

  // A review and a fix round are about work that exists, whatever their text names.
  const ofWork =
    (role === "reviewer" && prompt.ref === "<TASK>") || (role === "developer" && prompt.same);
  const wantsBranch = ofWork || slots.has("BRANCH") || slots.has("WORKTREE");
  const wantsReport = ofWork || slots.has("REPORT");
  if (task !== undefined && row !== undefined && (wantsBranch || wantsReport)) {
    const branch = row.branch.replace(/^`(.*)`$/, "$1").trim();
    if (branch === "" || branch === "-") reasons.push(`board.md names no branch for ${task}`);
    else if (!SAFE_BRANCH.test(branch) || branch.startsWith("-")) {
      // Not quoted: it is text of a file.
      reasons.push(`the branch name of ${task} in board.md holds characters that are not allowed`);
    } else if (!isTaskBranch(branch)) {
      reasons.push(
        `the branch of ${task} in board.md is no task's own: main, a request branch or a git form`,
      );
    } else {
      for (const other of rows) {
        const name = clean(plain(other.task), 20);
        const replaced = /^replaced\b/.test(plain(other.status).toLowerCase());
        const cell = other.branch.replace(/^`(.*)`$/, "$1").trim();
        // Capitals do not tell two branches apart on every disk.
        if (plain(other.task) !== task && !replaced && fold(cell) === fold(branch)) {
          reasons.push(`board.md gives ${task} and ${name} the same branch`);
        }
      }
      values.BRANCH = branch;
      const there = await gitRead(ctx, "rev-parse", "--verify", "-q", `refs/heads/${branch}`);
      if (there.code !== 0) reasons.push(`the branch of ${task} is gone from this checkout`);
      values.WORKTREE = (await worktreeOf(ctx, branch)) ?? NO_WORKTREE;
    }
    if (wantsReport) {
      try {
        const report = await taskReport(ctx, r, task);
        if (report === null) reasons.push(`there is no report of ${task}`);
        else values.REPORT = report.path;
      } catch (error) {
        note(error);
      }
    }
  }

  let specialist = "";
  if (name === "request-review") {
    if (REVIEW_SPECIALISTS.includes(asked.specialist ?? "")) {
      specialist = asked.specialist as string;
      values.SPECIALIST_NAME = specialist;
    } else reasons.push("request-review needs --specialist security or infra-deploy");
  } else {
    if (asked.specialist !== undefined) reasons.push("--specialist goes with request-review only");
    // Only its own keys: a kind such as "constructor" is refused above, not looked up.
    const roles = Object.hasOwn(WITH_SPECIALIST, r.kind) ? WITH_SPECIALIST[r.kind] : undefined;
    if (slots.has("SPECIALIST") && roles?.includes(role)) {
      specialist = r.kind;
    }
  }
  if (specialist !== "") {
    attempt(() => projectFile(ctx, `${SPECIALISTS}/${specialist}.md`));
  }
  // request-review names its file in its own text.
  values.SPECIALIST =
    specialist === "" || name === "request-review" ? "" : `${SPECIALISTS}/${specialist}.md`;

  // The round that this prompt is about goes into the file name.
  let round: number | null = null;
  if (slots.has("LAST_REVIEW") || slots.has("ROUND")) {
    const stem = task ?? (specialist === "" ? undefined : `request-${specialist}`);
    const review = stem === undefined ? null : (attempt(() => newestReview(r, stem)) ?? null);
    if (slots.has("LAST_REVIEW")) {
      if (review === null) reasons.push(`there is no review of ${clean(stem ?? name, 40)} yet`);
      else {
        values.LAST_REVIEW = review.path;
        round = review.round;
      }
    }
    if (slots.has("ROUND")) {
      if (takes === "milestone") round = gateRound(r, asked.subject as string);
      else if (stem !== undefined) round = (review?.round ?? 0) + 1;
      if (round !== null) values.ROUND = String(round);
    }
  }

  // The brief is only looked at here; the prompt names it by its path. A fix round needs none,
  // as a sync task has none; one that is there is checked all the same.
  values.UNSLOP = "";
  let noBrief = "";
  const isFix = role === "developer" && prompt.same;
  if (task !== undefined && (isFix || prompt.needs.includes("tasks/<TASK>.md"))) {
    const path = `tasks/${task}.md`;
    // A brief that is needed and not there is a reason already.
    const found = entry(join(r.dir, path)) !== null;
    const brief = found ? attempt(() => readChecked(ctx, requestFile(r, path), path)) : undefined;
    const sync = /\bsync\b/i.test(`${row?.title} ${row?.status}`);
    if (isFix && !found && !sync) {
      noBrief = `note: ${path} is not there, and board.md does not mark ${task} as a sync task`;
    }
    if (brief !== undefined) {
      reasons.push(...briefProblems(path, brief));
      if (namesSkill(brief)) values.UNSLOP = "yes";
    }
  }

  const known = {
    prompts: [...file.prompts.keys()],
    subjects: [
      ...rows.map((one) => plain(one.task)),
      ...rows.flatMap((one) => /^(WP-[0-9]+)-/.exec(plain(one.task))?.[1] ?? []),
      ...namesOf(r, "wp"),
      ...namesOf(r, "milestones"),
    ],
  };
  const notes = attempt(() => {
    const there = entry(join(r.dir, "notes.md")) !== null;
    const text = there ? readChecked(ctx, requestFile(r, "notes.md"), "notes.md") : null;
    return readNotes(text, known, { role, prompt: name, subject });
  });
  if (notes !== undefined) {
    reasons.push(...notes.problems);
    values.NOTES = notes.text;
  }

  values.NOTE = asked.note?.trim() ?? "";
  if (asked.note !== undefined) {
    const lineEnd = /[\n\r\u2028\u2029]/;
    if (lineEnd.test(asked.note)) reasons.push("--note is more than one line");
    if (holdsUnseen(asked.note.replace(new RegExp(lineEnd, "g"), ""))) {
      reasons.push("--note holds an invisible or control character");
    }
    if (Array.from(asked.note).length > MAX_NOTE) {
      reasons.push(`--note is over ${MAX_NOTE} characters`);
    }
    for (const [what, pattern] of MARKS) {
      if (pattern.test(asked.note)) reasons.push(`--note: ${what} is not allowed`);
    }
    if (STARTS_FENCE.test(asked.note)) reasons.push("--note must not start with a code fence");
  }

  const from: string[] = [];
  for (const one of asked.from) {
    const path = needed(one);
    if (path === undefined) continue;
    attempt(() => {
      // Its name stands in the prompt, so it may hold nothing that reads as words.
      if (!SAFE_BRANCH.test(relative(realpathSync.native(r.dir), path))) {
        throw new Refusal(`--from: characters that are not allowed in ${clean(one, 100)}`);
      }
      readChecked(ctx, path, one);
      from.push(path);
    });
  }
  values.FROM = from.join("\n");

  let safety: string | null = null;
  const unfilled = new Set<string>();
  // Every new agent gets the rules, and so does a message whose text asks for them.
  if (!prompt.same || slots.has("SAFETY")) {
    safety =
      attempt(() => safetyBlock(projectFile(ctx, SAFETY)))?.replace(
        /\{\{[A-Z0-9_]+\}\}/g,
        (slot) => {
          unfilled.add(slot);
          return NOT_NAMED;
        },
      ) ?? "";
    values.SAFETY = safety;
  }

  for (const slot of ["REPO_ROOT", "REQ_DIR", "REPORT", "LAST_REVIEW", "WORKTREE"]) {
    if (UNSEEN.test(values[slot] ?? "")) {
      reasons.push(`<${slot}> holds a control character or a line break`);
    }
  }
  // A folder's name could read as an instruction. Only what this checkout's path does not share
  // is held to plain characters: the person's own folders may hold anything.
  const own = realpathSync.native(ctx.root).split(sep);
  for (const slot of ["WORKTREE", "REPORT"]) {
    const value = values[slot];
    if (!slots.has(slot) || value === undefined || value === NO_WORKTREE) continue;
    const parts = value.split(sep);
    let shared = 0;
    while (shared < own.length && parts[shared] === own[shared]) shared++;
    if (!/^[A-Za-z0-9._/-]*$/.test(parts.slice(shared).join("/"))) {
      reasons.push(
        `the folder of the worktree of ${task} holds characters that are not allowed: move it with git worktree move`,
      );
    }
  }
  const key = ctx.env.DEVFLOW_LINEAR_KEY?.trim();
  const sources: [string, string][] = [
    ["notes.md", values.NOTES ?? ""],
    ["--note", values.NOTE],
    ["a file name given with --from to be read", values.FROM],
    [SAFETY, safety ?? ""],
    [PROMPTS, [prompt.text, ...paragraphs].join("\n")],
  ];
  const keyed = sources.filter(([, text]) => holdsKey(text, key)).map(([source]) => source);
  for (const source of keyed) reasons.push(`${source} holds a key, or text shaped like one`);
  if (reasons.length > 0) throw refuse();

  const text = attempt(() => fillPrompt(file, name, values));
  if (text === undefined) throw refuse();
  reasons.push(...finishedProblems(text, safety, returnBlock(file, prompt, values)));
  if (holdsKey(text, key)) reasons.push("the finished prompt holds a key, or text shaped like one");
  const folder = join(r.dir, "prompts");
  if (entry(folder)?.isDirectory() === false) reasons.push("prompts/ is not a folder");
  if (reasons.length > 0) throw refuse();

  const suffix = round === null ? "" : `-r${round}`;
  const kindOf = name === "request-review" ? `-${specialist}` : "";
  const stem = `${subject === "" ? "" : `${subject}-`}${name}${kindOf}${suffix}`;
  const path = join(folder, `${stem}.md`);
  mkdirSync(folder, { recursive: true });
  replaceFile(path, text, 0o600);

  if (noBrief !== "") ctx.err(noBrief);
  if (unfilled.size > 0) {
    ctx.err(`note: not filled in, in ${SAFETY}: ${[...unfilled].join(", ")}`);
  }
  const who = prompt.same ? `a message to the same ${role}` : `a new ${role}`;
  ctx.out(`to: ${who}${prompt.background ? ", in the background" : ""}`);
  // Never cut: an agent must be able to open it.
  ctx.out(`text: Read ${path} and do exactly what it says.`);
  ok(ctx, subject === "" ? r.id : `${r.id}/${subject}`, `${name} prompt written`);
}

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow prompt NAME ID [T3]   write an agent's whole prompt to a file; no NAME: the names
  [SUBJECT] is a task (T3), a milestone (M1) or a work package (WP-101), as the name takes it
  --from FILE: a file of the request folder that the agent reads as data; may be there again
  --specialist security|infra-deploy: for request-review
  --note "TEXT": one line of at most 300 characters for this one prompt
  notes.md of the request holds what every agent must know, under "## All", or none
  Example: devflow prompt developer 20260105-sign-in T3`,
  async run(ctx, args) {
    if (args.length === 0) return list(ctx);
    await make(ctx, parse(args));
  },
};
