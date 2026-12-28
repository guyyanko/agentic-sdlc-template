// The map of the Linear commands, for the command line and for the lifecycle commands.
import type { Command } from "../../core/context.ts";
import { command as board } from "./board.ts";
import { command as claim } from "./claim.ts";
import { command as comment } from "./comment.ts";
import { command as doc } from "./doc.ts";
import { command as find } from "./find.ts";
import { command as create } from "./new.ts";
import { command as next } from "./next.ts";
import { command as project } from "./project.ts";
import { command as set } from "./set.ts";
import { command as setup } from "./setup.ts";
import { command as show } from "./show.ts";

export const LINEAR_COMMANDS: ReadonlyMap<string, Command> = new Map<string, Command>([
  ["board", board],
  ["next", next],
  ["show", show],
  ["find", find],
  ["claim", claim],
  ["new", create],
  ["set", set],
  ["comment", comment],
  ["doc", doc],
  ["project", project],
  ["setup", setup],
]);
