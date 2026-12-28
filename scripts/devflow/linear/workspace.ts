// The one comparison of the workspace the key opens with the one the settings name.
import { clean, SetupRefusal } from "../core/output.ts";

/** For what only chooses work, and for `check` and `setup`: another name than the settings'. */
export function sameWorkspace(urlKey: string, named: string | undefined): void {
  if (named !== undefined && urlKey !== named) {
    throw new SetupRefusal(
      `the key opens the workspace "${clean(urlKey, 40)}", but devflow.config.json names "${clean(named, 40)}"`,
    );
  }
}

/** For everything that writes: the settings must name a workspace, and it must be this one. */
export function writableWorkspace(urlKey: string, named: string | undefined): void {
  if (named === undefined) {
    throw new SetupRefusal(
      `devflow.config.json names no workspace; set linear.workspace to "${clean(urlKey, 40)}" if that is the right one`,
    );
  }
  sameWorkspace(urlKey, named);
}
