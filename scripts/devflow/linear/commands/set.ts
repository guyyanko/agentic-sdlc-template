// Not built yet: a later task replaces this file.
import type { Command } from "../../core/context.ts";
import { Failure } from "../../core/output.ts";

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  set ID [state="..."] [+label] [-label] [blocked-by=ID] [assignee=me|none]
      [body=FILE | section=FILE]`,
  async run() {
    throw new Failure("not built yet");
  },
};
