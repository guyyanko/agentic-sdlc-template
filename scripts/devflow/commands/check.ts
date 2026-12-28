// `devflow check`: the key, Linear, who you are, the team, and the names in the settings file.
import { join } from "node:path";
import type { Command, Ctx, JsonStore } from "../core/context.ts";
import { answer, clean, ok, Refusal, UsageError } from "../core/output.ts";
import { configHome, homeDir } from "../core/settings.ts";
import { type LinearClient, LinearError } from "../linear/client.ts";
import { createIds } from "../linear/ids.ts";
import { clientFor } from "../linear/read.ts";
import { sameWorkspace } from "../linear/workspace.ts";

/** Nothing is taken from the cache of names: every answer is live. */
function memory(): JsonStore {
  const files = new Map<string, unknown>();
  return {
    read: <T>(name: string) => (files.get(name) as T | undefined) ?? null,
    write: (name, value) => {
      files.set(name, value);
    },
  };
}

/** Each question is asked once, however many names are looked up in the answer. */
function once(client: LinearClient): LinearClient {
  const asked = new Map<string, Promise<unknown>>();
  return {
    mutate: client.mutate,
    query<T>(doc: string, vars?: object): Promise<T> {
      const id = `${doc}\n${JSON.stringify(vars ?? {})}`;
      const known = asked.get(id) ?? client.query<T>(doc, vars);
      asked.set(id, known);
      return known as Promise<T>;
    },
  };
}

/** Why a name was not found; anything else that went wrong is thrown on. */
async function missing(look: () => Promise<unknown>): Promise<string | null> {
  try {
    await look();
    return null;
  } catch (e) {
    // The client's own refusals start with "Linear"; those of the name lookup do not.
    if (e instanceof LinearError && e.kind === "rejected" && !e.message.startsWith("Linear ")) {
      return e.message;
    }
    throw e;
  }
}

/** Where "me" is set, as a person would write it. */
function meSetting(env: NodeJS.ProcessEnv): string {
  if (env.DEVFLOW_ME) return "DEVFLOW_ME";
  const file = "devflow/settings.json";
  const usual = configHome(env) === join(homeDir(env), ".config");
  const where = join(usual ? "~/.config" : configHome(env), file);
  return `"me" in ${where}`;
}

async function run(ctx: Ctx, args: string[]): Promise<void> {
  if (args.length > 0) throw new UsageError("check takes no arguments");
  const { team, workspace, states, labels } = ctx.config.linear;
  const ids = createIds(once(clientFor(ctx)), memory(), team);

  const viewer = await ids.viewer();
  const { urlKey } = await ids.workspace();
  sameWorkspace(urlKey, workspace);
  if (!ctx.settings.me.includes(viewer.id.toLowerCase())) {
    throw new Refusal(`this key is user ${clean(viewer.id, 40)}: add it to ${meSetting(ctx.env)}`);
  }
  await ids.team();

  const noStates: string[] = [];
  for (const name of Object.values(states)) {
    const why = await missing(() => ids.state(name));
    if (why !== null) noStates.push(why);
  }
  if (noStates.length > 0) {
    const absent = noStates.every((why) => why.startsWith("no state "));
    const what = absent
      ? "names states the team does not have"
      : "has state names that do not each match one state";
    throw new Refusal(`devflow.config.json ${what}`, noStates);
  }

  const wanted = [labels.types, labels.kinds, labels.sizes, labels.areas].flatMap((group) =>
    Object.values(group),
  );
  const noLabels: string[] = [];
  for (const name of new Set(wanted)) {
    const why = await missing(() => ids.labels([name]));
    if (why?.startsWith("no label ")) noLabels.push(name);
    // There, but not as one label: setup cannot help, so the reason is passed on.
    else if (why !== null) ctx.err(answer(`note: ${why}`));
  }
  if (noLabels.length > 0) {
    const names = clean(noLabels.join(", "), 120);
    ctx.err(answer(`note: labels not found: ${names}; see devflow linear setup`));
  }

  if (workspace === undefined) {
    ctx.err(
      answer(
        `note: devflow.config.json names no workspace, so nothing can be written; set linear.workspace to "${clean(urlKey, 40)}"`,
      ),
    );
  }

  const source = ctx.env.DEVFLOW_LINEAR_KEY ? "the environment" : "a file";
  const who = `${clean(viewer.displayName, 40)} (${clean(viewer.id, 40)})`;
  ok(ctx, "check", `workspace ${clean(urlKey, 40)}, you are ${who}, key from ${source}`);
}

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  devflow check                 is the key there, does Linear answer, who am I
  example: devflow check`,
  run,
};
