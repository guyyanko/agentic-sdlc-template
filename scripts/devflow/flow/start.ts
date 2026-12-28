// `devflow start`: not built yet.
import type { Command } from "../core/context.ts";
import { Failure } from "../core/output.ts";

export const command: Command = {
  needsConfig: "optional",
  live: false,
  usage: `  devflow start SLUG --kind K --size S [--issue ID --area A,B]`,
  async run() {
    throw new Failure("not built yet");
  },
};
