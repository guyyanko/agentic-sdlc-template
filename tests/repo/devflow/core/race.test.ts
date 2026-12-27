// The file at a path is swapped between opening it and checking it.
import { fstatSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { readInput } from "../../../../scripts/devflow/core/files.ts";
import { readKey } from "../../../../scripts/devflow/core/key.ts";
import { cleanup, context, home, project, put, temp, thrown } from "./helpers.ts";

vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return { ...real, fstatSync: vi.fn(real.fstatSync) };
});

afterAll(cleanup);

/** At the next check of an open file, put another file at `path`. */
async function swapAtNextCheck(path: string) {
  const real = await vi.importActual<typeof import("node:fs")>("node:fs");
  const other = put(join(temp(), "other"), "other-text-not-real", 0o600);
  vi.mocked(fstatSync).mockImplementationOnce(((fd: number) => {
    const stat = real.fstatSync(fd);
    renameSync(other, path);
    return stat;
  }) as typeof fstatSync);
}

describe("a file swapped while it is read", () => {
  it("is refused as a key file", async () => {
    const dir = home();
    await swapAtNextCheck(join(dir, ".config/devflow/linear.key"));
    expect(thrown(() => readKey({ HOME: dir })).message).toBe(
      "~/.config/devflow/linear.key changed while it was read; try again",
    );
  });

  it("is refused as a text to send", async () => {
    const root = project();
    const ctx = context(root, { HOME: home() });
    await swapAtNextCheck(put(join(root, "note.md"), "first"));
    expect(thrown(() => readInput(ctx, "note.md")).message).toBe(
      "the file changed while it was read: note.md",
    );
  });
});
