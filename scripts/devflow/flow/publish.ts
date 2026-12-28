// `devflow publish`: not built yet.
import type { Command } from "../core/context.ts";
import { Failure } from "../core/output.ts";

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow publish ID --title T  check that it is ready, then open the pull request`,
  async run() {
    throw new Failure("not built yet");
  },
};
