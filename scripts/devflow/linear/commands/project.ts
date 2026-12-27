// Not built yet: a later task replaces this file.
import type { Command } from "../../core/context.ts";
import { Failure } from "../../core/output.ts";

export const command: Command = {
  needsConfig: true,
  live: true,
  usage: `  project create "NAME" [--body FILE]
  project update "NAME" FILE [--health onTrack|atRisk|offTrack]
  project milestones "NAME"
  project milestone "NAME" "TITLE" [--date YYYY-MM-DD]
  project complete "NAME"`,
  async run() {
    throw new Failure("not built yet");
  },
};
