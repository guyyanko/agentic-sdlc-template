// The queue of writes that could not be sent yet. Not built yet: nothing is ever waiting.
import type { Ctx } from "../core/context.ts";

export async function flushQueue(_ctx: Ctx): Promise<void> {}
