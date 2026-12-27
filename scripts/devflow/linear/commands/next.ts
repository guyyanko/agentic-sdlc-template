// Not built yet: a later task replaces this file.
import type { Command } from "../../core/context.ts";
import { Failure } from "../../core/output.ts";

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: "  next                          the next issue to pick up, with reasons",
  async run() {
    throw new Failure("not built yet");
  },
};
