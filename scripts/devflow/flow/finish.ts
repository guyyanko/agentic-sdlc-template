// `devflow finish`: not built yet.
import type { Command } from "../core/context.ts";
import { Failure } from "../core/output.ts";

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow finish ID             after the merge: close it and move its follow-ups`,
  async run() {
    throw new Failure("not built yet");
  },
};
