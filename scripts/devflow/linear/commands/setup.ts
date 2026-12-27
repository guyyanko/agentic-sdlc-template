// Not built yet: a later task replaces this file.
import type { Command } from "../../core/context.ts";
import { Failure } from "../../core/output.ts";

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: "  setup [--check]               create missing labels; never rename or remove",
  async run() {
    throw new Failure("not built yet");
  },
};
