// Not built yet: a later task replaces this file.
import type { Command } from "../core/context.ts";
import { Failure } from "../core/output.ts";

export const command: Command = {
  needsConfig: false,
  live: false,
  usage: "  devflow install DIR           copy this tool into a project, or update it there",
  async run() {
    throw new Failure("not built yet");
  },
};
