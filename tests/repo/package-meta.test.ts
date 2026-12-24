import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// One exact Node and pnpm everywhere: .node-version and package.json (local) and the CI workflow.
// Also: every package.json names a licence, the same one everywhere.
const root = join(import.meta.dirname, "..", "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const pinned = read(".node-version").trim();

const packageFiles = [
  "package.json",
  ...["apps", "packages"]
    .filter((dir) => existsSync(join(root, dir)))
    .flatMap((dir) =>
      readdirSync(join(root, dir), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => `${dir}/${d.name}/package.json`),
    ),
];

describe("the Node version", () => {
  it("is pinned to an exact 24.x of at least 24.2", () => {
    const [major, minor] = pinned.split(".").map(Number);
    expect(pinned).toMatch(/^24\.[0-9]+\.[0-9]+$/);
    expect(major === 24 && (minor ?? 0) >= 2).toBe(true);
  });

  it("the CI workflow uses exactly that version, and the pnpm of package.json", () => {
    const ci = read(".github/workflows/ci.yml");
    const nodes = [...ci.matchAll(/node-version: (\S+)/g)].map((m) => m[1]);
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) expect(node).toBe(pinned);
    const { packageManager } = JSON.parse(read("package.json")) as { packageManager: string };
    expect(ci).toContain(`npm install -g ${packageManager} `);
  });

  it("the root package.json asks for Node 24.2 or newer, and no package asks for less", () => {
    const engines = packageFiles.map((file) => ({
      file,
      node: (JSON.parse(read(file)) as { engines?: { node?: string } }).engines?.node,
    }));
    expect(engines[0]?.node).toBe(">=24.2");
    for (const { node } of engines) if (node !== undefined) expect(node).toBe(">=24.2");
  });
});

describe("the licence", () => {
  const licence = (file: string) => (JSON.parse(read(file)) as { license?: string }).license;

  it.each(packageFiles)("%s names one, the same as the root package.json", (file) => {
    expect(licence(file)).toBeTruthy();
    expect(licence(file)).toBe(licence("package.json"));
  });
});
