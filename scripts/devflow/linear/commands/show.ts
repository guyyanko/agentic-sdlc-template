// Not built yet: a later task replaces this file.
import type { Command } from "../../core/context.ts";
import { Failure } from "../../core/output.ts";

export const command: Command = {
  needsConfig: true,
  live: true,
  usage:
    '  show ID [SECTION|body]        one issue, one "## Section", or the description in a file',
  async run() {
    throw new Failure("not built yet");
  },
};
