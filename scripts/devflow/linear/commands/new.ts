// Not built yet: a later task replaces this file.
import type { Command } from "../../core/context.ts";
import { Failure } from "../../core/output.ts";

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  new "TITLE" --type T [--parent ID] [--project P] [--milestone M] [--priority P] [--body FILE]
      [--kind K] [--size S] [--area A,B] [--label L] [--blocked-by ID]`,
  async run() {
    throw new Failure("not built yet");
  },
};
