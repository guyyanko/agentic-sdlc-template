// `devflow install DIR`: copy this tool into a project, or update the copy there. The new folder
// is put together beside the old one and then moved into its place, so a failure leaves the old
// one as it was. There is no force option.
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  type Dirent,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isInside } from "../core/config.ts";
import type { Command, Ctx } from "../core/context.ts";
import { clean, Failure, ok, Refusal, UsageError } from "../core/output.ts";

/** Beside the `.ts` files, only these come along. */
const BESIDE = ["devflow.sh", "VERSION", "README.md", "devflow.config.example.json"];
const MANIFEST = "INSTALLED.json";
/**
 * Written into the copy, not copied: without it a project whose package.json says "commonjs"
 * could not run the copy.
 */
const PACKAGE = "package.json";
const PACKAGE_TEXT = '{ "private": true, "type": "module" }\n';
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const NAMED = 5;

type Manifest = { version: string; files: Record<string, string> };
type Content = { bytes: Buffer; mode: number };

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "unknown error";

/** The entry itself, without following a link; null when there is none. */
function look(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(code(error))) return null;
    throw error;
  }
}

function sameFolder(a: string, b: string): boolean {
  const [x, y] = [statSync(a), statSync(b)];
  return x.ino === y.ino && x.dev === y.dev;
}

/** `path` is `folder` or lies below it, also when the two are spelled with other capitals. */
function within(folder: string, path: string): boolean {
  for (let at = path; ; at = dirname(at)) {
    if (look(at) !== null && sameFolder(folder, at)) return true;
    if (dirname(at) === at) return false;
  }
}

/** The top of the git checkout that holds `dir`, when there is one. */
function checkoutOf(dir: string): string | null {
  for (let at = dir; ; at = dirname(at)) {
    if (look(join(at, ".git")) !== null) return at;
    if (dirname(at) === at) return null;
  }
}

const holds = (path: string, part: string) => path.toLowerCase().split(sep).includes(part);
const inNodeModules = (path: string) => holds(path, "node_modules");

/** The files to copy, by their path below the tool's folder. Links are not followed. */
function sources(tool: string, below = ""): string[] {
  const entries: Dirent[] = readdirSync(join(tool, below), { withFileTypes: true });
  return entries.flatMap((entry) => {
    const name = below === "" ? entry.name : `${below}/${entry.name}`;
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    if (entry.isDirectory()) return sources(tool, name);
    const wanted = entry.name.endsWith(".ts") || (below === "" && BESIDE.includes(entry.name));
    return entry.isFile() && wanted ? [name] : [];
  });
}

function readTool(tool: string): { version: string; files: Map<string, Content> } {
  const files = new Map<string, Content>();
  for (const name of sources(tool).sort()) {
    const path = join(tool, name);
    files.set(name, { bytes: readFileSync(path), mode: statSync(path).mode & 0o777 });
  }
  const missing = BESIDE.filter((name) => !files.has(name));
  if (missing.length > 0) throw new Failure(`this copy of devflow lacks ${missing.join(", ")}`);
  const version = (files.get("VERSION") as Content).bytes.toString("utf8").trim();
  if (!VERSION.test(version)) throw new Failure("the VERSION file of this copy is not a version");
  files.set(PACKAGE, { bytes: Buffer.from(PACKAGE_TEXT), mode: 0o644 });
  return { version, files };
}

/** Where the copy goes, after every reason not to write there. */
function target(tool: string, arg: string, cwd: string) {
  const refuse = (why: string) => new Refusal(`${why}: ${clean(arg, 120)}`);
  const named = resolve(cwd, arg);
  let dir: string;
  try {
    dir = realpathSync.native(named);
  } catch {
    throw refuse("no such folder");
  }
  if (!statSync(dir).isDirectory()) throw refuse("not a folder");
  if (inNodeModules(named) || inNodeModules(dir)) throw refuse("inside node_modules");
  if (look(join(dir, ".git")) === null) throw refuse("not the top of a git checkout");
  const checkout = checkoutOf(tool);
  if (within(tool, dir) || (checkout !== null && sameFolder(checkout, dir))) {
    throw refuse("this is the tool's own folder or checkout");
  }

  /** A link or a file where a folder belongs. `scripts` may be a link that stays inside. */
  const folder = (path: string, name: string): string => {
    const stat = look(path);
    if (stat === null) return path;
    let real: string;
    try {
      real = realpathSync.native(path);
    } catch {
      throw refuse(`${name} is a link that leads nowhere`);
    }
    if (!isInside(dir, real)) throw refuse(`${name} is a link that leads out of the folder`);
    if (inNodeModules(real)) throw refuse(`${name} leads into node_modules`);
    if (holds(relative(dir, real), ".git")) throw refuse(`${name} leads into .git`);
    if (within(tool, real)) throw refuse(`${name} leads into the tool's own folder`);
    if (!statSync(real).isDirectory()) throw refuse(`${name} is not a folder`);
    return real;
  };
  const scripts = folder(join(dir, "scripts"), "scripts");
  const into = join(scripts, "devflow");
  folder(into, "scripts/devflow");
  if (look(into)?.isSymbolicLink()) throw refuse("scripts/devflow is a link");
  return { dir, scripts, into };
}

/**
 * A path from INSTALLED.json that stays below the folder it was read from. An empty or absolute
 * path has an empty part.
 */
const staysBelow = (path: string) =>
  !path.includes("\\") &&
  !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

function readManifest(into: string): Manifest | null {
  const path = join(into, MANIFEST);
  const stat = look(path);
  if (stat === null) return null;
  const damaged = new Refusal(`${MANIFEST} there is damaged; nothing was written`);
  if (!stat.isFile()) throw damaged;
  let value: Partial<Manifest> | null;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw damaged;
  }
  const { version, files } = value ?? {};
  if (typeof version !== "string" || !VERSION.test(version)) throw damaged;
  if (typeof files !== "object" || files === null || Array.isArray(files)) throw damaged;
  if (Object.values(files).some((hash) => typeof hash !== "string")) throw damaged;
  const out = Object.keys(files).filter((name) => !staysBelow(name));
  if (out.length > 0) {
    throw new Refusal(
      `${MANIFEST} there names a path outside scripts/devflow: ${clean(out[0] as string, 80)}`,
    );
  }
  return { version, files };
}

/**
 * How one file of the copy stands: not there, or the hash of what is there. "other" is a link, a
 * folder in the file's place, or a file or link where one of its folders belongs.
 */
function standing(into: string, name: string): string | null {
  const parts = name.split("/");
  let at = into;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    const stat = look(at);
    if (stat === null) return null;
    const last = i === parts.length - 1;
    if (last ? !stat.isFile() : !stat.isDirectory()) return "other";
  }
  return sha(readFileSync(at));
}

function named(names: string[]): string {
  const more = names.length > NAMED ? ` and ${names.length - NAMED} more` : "";
  return `${names.slice(0, NAMED).join(", ")}${more}`;
}

/** What was changed by hand: it would be lost, or written over. A deleted file is put back. */
function changedByHand(into: string, old: Manifest, files: Map<string, Content>): string[] {
  const names = new Set([...Object.keys(old.files), ...files.keys()]);
  return [...names].sort().filter((name) => {
    const there = standing(into, name);
    if (there === null) return false;
    // Not listed there before: a file someone made, which only the same content may replace.
    const listed = Object.hasOwn(old.files, name) ? old.files[name] : undefined;
    const next = files.get(name);
    return there !== listed && (next === undefined || there !== sha(next.bytes));
  });
}

/** Put the new folder together in a work folder inside DIR, then move it into place. */
function replace(
  to: { dir: string; scripts: string; into: string },
  files: Map<string, Content>,
  obsolete: string[],
  manifest: Manifest,
): void {
  let work: string | null = null;
  let keep = false;
  try {
    work = mkdtempSync(join(to.dir, ".devflow-install-"));
    const next = join(work, "new");
    const previous = join(work, "old");
    const exists = look(to.into) !== null;
    // What is there and not ours stays.
    if (exists) cpSync(to.into, next, { recursive: true, verbatimSymlinks: true });
    else mkdirSync(next);
    for (const name of obsolete) rmSync(join(next, name), { force: true });
    for (const [name, { bytes, mode }] of files) {
      const path = join(next, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
      chmodSync(path, mode);
    }
    writeFileSync(join(next, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    mkdirSync(to.scripts, { recursive: true });
    if (exists) renameSync(to.into, previous);
    try {
      renameSync(next, to.into);
    } catch (error) {
      if (exists) {
        try {
          renameSync(previous, to.into);
        } catch {
          keep = true;
          const where = relative(to.dir, previous);
          throw new Failure(`the old scripts/devflow is now in ${where}; move it back by hand`);
        }
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(`nothing was changed: ${code(error)} while writing`);
  } finally {
    if (work !== null && !keep) rmSync(work, { recursive: true, force: true });
  }
}

async function run(ctx: Ctx, args: string[]): Promise<void> {
  const [arg, ...more] = args;
  if (arg === undefined || arg === "" || arg.startsWith("-") || more.length > 0) {
    throw new UsageError("install takes one folder");
  }
  const tool = realpathSync.native(join(import.meta.dirname, ".."));
  const to = target(tool, arg, ctx.cwd);
  const { version, files } = readTool(tool);
  const manifest: Manifest = {
    version,
    files: Object.fromEntries([...files].map(([name, { bytes }]) => [name, sha(bytes)])),
  };
  const ref = `"${clean(to.dir, 120)}"`;

  const exists = look(to.into) !== null;
  const old = exists ? readManifest(to.into) : null;
  if (exists && old === null) {
    const there = named(readdirSync(to.into).sort()) || "(empty)";
    throw new Refusal(
      `scripts/devflow is there without ${MANIFEST}, so it is left alone: ${clean(there, 120)}`,
    );
  }
  let obsolete: string[] = [];
  if (old !== null) {
    const changed = changedByHand(to.into, old, files);
    if (changed.length > 0) {
      throw new Refusal(
        `changed by hand since the last install, so nothing was written: ${clean(named(changed), 120)}`,
      );
    }
    obsolete = Object.keys(old.files).filter((name) => !files.has(name));
    const same =
      old.version === version &&
      obsolete.length === 0 &&
      [...files.keys()].every(
        (name) =>
          old.files[name] === manifest.files[name] &&
          standing(to.into, name) === manifest.files[name],
      );
    if (same) return ok(ctx, ref, `devflow is already ${version}`);
  }

  replace(to, files, obsolete, manifest);
  ctx.err("next: copy scripts/devflow/devflow.config.example.json to devflow.config.json,");
  ctx.err("fill it in if that is new, then commit the folder scripts/devflow");
  if (old === null) ok(ctx, ref, `devflow ${version} installed (${files.size} files)`);
  else ok(ctx, ref, `devflow updated from ${old.version} to ${version}`);
}

export const command: Command = {
  needsConfig: false,
  live: false,
  usage: `  devflow install DIR           copy this tool into a project, or update it there
  DIR is the top of a git checkout. A copy changed by hand is left alone.
  devflow.config.json is never written.
  Example: devflow install ../acme-app`,
  run,
};
