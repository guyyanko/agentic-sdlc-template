// The project settings file, devflow.config.json: found from any sub-folder and checked in one go.
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Refusal } from "./output.ts";

export const CONFIG_FILE = "devflow.config.json";

export type StateKey = "backlog" | "todo" | "inProgress" | "inReview" | "done";
export type TypeKey = "request" | "workPackage" | "needsYou" | "task";
export type Config = {
  version: 1;
  name: string;
  linear: {
    team: string;
    workspace?: string;
    states: Record<StateKey, string>;
    labels: {
      types: Record<TypeKey, string>;
      kinds: Record<string, string>;
      sizes: Record<string, string>;
      areas: Record<string, string>;
    };
    projects: { ignore: string[]; requiredFor: TypeKey[] };
    sections: string[];
  };
  limits: {
    outputChars: number;
    outputLines: number;
    listItems: number;
    fileBytes: number;
    maxWaitSec: number;
    fullRefreshHours: number;
  };
  folders: { out: string };
};

const STATES: StateKey[] = ["backlog", "todo", "inProgress", "inReview", "done"];
const TYPES: TypeKey[] = ["request", "workPackage", "needsYou", "task"];
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const FORBIDDEN = new Set(["key", "keyfile", "token", "url", "endpoint"]);
const DEFAULT_LIMITS: Config["limits"] = {
  outputChars: 4000,
  outputLines: 80,
  listItems: 30,
  fileBytes: 200_000,
  maxWaitSec: 20,
  fullRefreshHours: 24,
};
/** More than any project needs; a larger number is a slip that would only flood or hang. */
const MAX_LIMITS: Config["limits"] = {
  outputChars: 100_000,
  outputLines: 2000,
  listItems: 500,
  fileBytes: 10_000_000,
  maxWaitSec: 600,
  fullRefreshHours: 8760,
};

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const at = (path: string, field: string) => (path === "" ? field : `${path}.${field}`);

export function isInside(base: string, path: string): boolean {
  const rel = relative(base, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Where `path` really leads once links are followed; the part that does not exist yet is kept
 * as written. Null when a link leads nowhere.
 */
export function realTarget(path: string): string | null {
  try {
    lstatSync(path);
  } catch {
    const up = dirname(path);
    if (up === path) return path;
    const real = realTarget(up);
    return real === null ? null : join(real, relative(up, path));
  }
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/**
 * A name as a disk that does not tell capitals apart may see it. Also folds look-alike spellings
 * of the same letters (long s, ligatures), which such a disk opens as the plain name.
 */
export const fold = (name: string) => name.normalize("NFKC").toUpperCase().toLowerCase();

/** The folders that git, Claude or devflow itself read, as one may stand at the top of a project. */
const PROTECTED = [".git", ".claude", ".githooks", ".github", "scripts/devflow"];
export const PROTECTED_LIST = ".git, .claude, .githooks, .github or scripts/devflow";

/** Whether the names of `path` below `base` pass through a protected folder. */
function namesProtected(base: string, path: string): boolean {
  if (!isInside(base, path)) return false;
  const names = `/${fold(relative(base, path)).split(sep).join("/")}/`;
  return PROTECTED.some((folder) => names.includes(`/${folder}/`));
}

/** Where a folder leads, also when it is a link to something that is not there yet. */
function leadsTo(path: string): string | null {
  const real = realTarget(path);
  if (real !== null) return real;
  try {
    return realTarget(resolve(dirname(path), readlinkSync(path)));
  } catch {
    return null;
  }
}

/**
 * Whether `path` is, or lies in, a folder devflow never writes to. Judged by its names below
 * `root`, as written and after following links, and by where the protected folders at the top of
 * `root` really lead.
 */
export function isProtected(root: string, path: string): boolean {
  const written = resolve(root, path);
  if (namesProtected(root, written)) return true;
  const real = realTarget(written);
  if (real === null) return false;
  if (namesProtected(realTarget(root) ?? root, real)) return true;
  return PROTECTED.some((folder) => {
    const lead = leadsTo(join(root, folder));
    return lead !== null && isInside(fold(lead), fold(real));
  });
}

/** The same for a folder to write into: one that would hold `scripts/devflow` is refused too. */
export const unfitFolder = (root: string, folder: string) =>
  isProtected(root, folder) || isProtected(root, join(folder, "devflow"));

/** The folder at or above `cwd` that holds the settings file. */
export function findRoot(cwd: string): string {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    if (dirname(dir) === dir) {
      throw new Refusal(`no ${CONFIG_FILE} here or above; see devflow.config.example.json`);
    }
  }
}

function forbidden(value: unknown, path: string, problems: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      forbidden(item, `${path}[${i}]`, problems);
    });
  }
  if (!isObj(value)) return;
  for (const [field, inner] of Object.entries(value)) {
    if (FORBIDDEN.has(field.toLowerCase())) {
      problems.push(`${at(path, field)}: this file can never set a key, a key path or an address`);
    } else forbidden(inner, at(path, field), problems);
  }
}

export function parseConfig(value: unknown, root: string): Config {
  const problems: string[] = [];
  forbidden(value, "", problems);

  /** An object with only these fields. */
  const object = (v: unknown, path: string, fields: string[], required: boolean): Obj => {
    if (v === undefined) {
      if (required) problems.push(`${path}: missing`);
      return {};
    }
    if (!isObj(v)) {
      problems.push(`${path || "the file"}: must be an object`);
      return {};
    }
    for (const field of Object.keys(v)) {
      if (!fields.includes(field) && !FORBIDDEN.has(field.toLowerCase())) {
        problems.push(`${at(path, field)}: unknown field`);
      }
    }
    return v;
  };
  const text = (v: unknown, path: string, fallback?: string): string => {
    if (v === undefined) {
      if (fallback === undefined) problems.push(`${path}: missing`);
      return fallback ?? "";
    }
    if (typeof v !== "string") problems.push(`${path}: must be text`);
    else if (v.trim() === "") problems.push(`${path}: must not be empty`);
    else return v;
    return "";
  };
  const list = (v: unknown, path: string, fallback: string[]): string[] => {
    if (v === undefined) return fallback;
    if (!Array.isArray(v)) {
      problems.push(`${path}: must be a list`);
      return [];
    }
    return v.map((item, i) => text(item, `${path}[${i}]`));
  };
  const words = (v: unknown, path: string, fallback: Record<string, string>) => {
    if (v === undefined) return fallback;
    if (!isObj(v)) {
      problems.push(`${path}: must be an object`);
      return {};
    }
    const out: [string, string][] = [];
    for (const [word, name] of Object.entries(v)) {
      if (word.trim() === "") problems.push(`${path}: has an empty word`);
      out.push([word, text(name, at(path, word))]);
    }
    return Object.fromEntries(out);
  };

  const top = object(value, "", ["version", "name", "linear", "limits", "folders"], true);
  if (top.version === undefined) problems.push("version: missing");
  else if (top.version !== 1) problems.push("version: must be 1");
  const name = text(top.name, "name");
  if (name !== "" && !NAME.test(name)) {
    problems.push("name: small letters, digits and dashes, at most 41 characters");
  }

  const linear = object(
    top.linear,
    "linear",
    ["team", "workspace", "states", "labels", "projects", "sections"],
    true,
  );
  const team = text(linear.team, "linear.team");
  const workspace =
    linear.workspace === undefined ? undefined : text(linear.workspace, "linear.workspace");
  const rawStates = object(linear.states, "linear.states", STATES, true);
  const states = Object.fromEntries(
    STATES.map((s) => [s, text(rawStates[s], `linear.states.${s}`)]),
  ) as Config["linear"]["states"];

  const labels = object(linear.labels, "linear.labels", ["types", "kinds", "sizes", "areas"], true);
  const rawTypes = object(labels.types, "linear.labels.types", TYPES, true);
  const types = Object.fromEntries(
    TYPES.map((t) => [
      t,
      text(rawTypes[t], `linear.labels.types.${t}`, t === "task" ? "task" : undefined),
    ]),
  ) as Config["linear"]["labels"]["types"];
  const kinds = words(labels.kinds, "linear.labels.kinds", { feat: "feat", "bug-fix": "bug-fix" });
  const sizes = words(labels.sizes, "linear.labels.sizes", {
    small: "small",
    medium: "medium",
    large: "large",
  });
  const areas = words(labels.areas, "linear.labels.areas", {});

  const projects = object(linear.projects, "linear.projects", ["ignore", "requiredFor"], false);
  const ignore = list(projects.ignore, "linear.projects.ignore", []);
  const requiredFor = list(projects.requiredFor, "linear.projects.requiredFor", ["workPackage"]);
  for (const type of requiredFor) {
    if (type !== "" && !(TYPES as string[]).includes(type)) {
      problems.push(`linear.projects.requiredFor: only ${TYPES.join(", ")}`);
    }
  }
  const sections = list(linear.sections, "linear.sections", ["Spec", "Design", "Plan", "Handoff"]);

  const rawLimits = object(top.limits, "limits", Object.keys(DEFAULT_LIMITS), false);
  const limits = { ...DEFAULT_LIMITS };
  for (const field of Object.keys(DEFAULT_LIMITS) as (keyof Config["limits"])[]) {
    const v = rawLimits[field];
    if (v === undefined) continue;
    // Waiting not at all is a choice; every other limit needs room for something.
    const least = field === "maxWaitSec" ? 0 : 1;
    if (typeof v !== "number" || !Number.isInteger(v) || v < least) {
      problems.push(`limits.${field}: must be a whole number, ${least} or more`);
    } else if (v > MAX_LIMITS[field]) {
      problems.push(`limits.${field}: must be ${MAX_LIMITS[field]} or less`);
    } else limits[field] = v;
  }

  const folders = object(top.folders, "folders", ["out"], false);
  const out = text(folders.out, "folders.out", ".build/devflow");
  if (out !== "") {
    if (isAbsolute(out)) problems.push("folders.out: must be relative to the project");
    else if (out.split(/[\\/]/).includes("..")) problems.push('folders.out: must not hold ".."');
    else {
      const realRoot = realpathSync.native(root);
      const real = realTarget(join(realRoot, out));
      if (real === null || real === realRoot || !isInside(realRoot, real)) {
        problems.push("folders.out: must stay inside the project, below its root");
      } else if (unfitFolder(realRoot, join(realRoot, out))) {
        problems.push(`folders.out: must not lie in ${PROTECTED_LIST}`);
      }
    }
  }

  if (problems.length > 0) {
    const many = problems.length === 1 ? "1 problem" : `${problems.length} problems`;
    throw new Refusal(`${CONFIG_FILE} has ${many}, listed on stderr`, problems);
  }
  return {
    version: 1,
    name,
    linear: {
      team,
      ...(workspace === undefined ? {} : { workspace }),
      states,
      labels: { types, kinds, sizes, areas },
      projects: { ignore, requiredFor: requiredFor as TypeKey[] },
      sections,
    },
    limits,
    folders: { out },
  };
}

export function loadConfig(root: string): Config {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(root, CONFIG_FILE), "utf8"));
  } catch {
    // The parser's own words quote the file, which may hold something it should not.
    throw new Refusal(`${CONFIG_FILE} cannot be read as JSON`);
  }
  return parseConfig(value, root);
}
