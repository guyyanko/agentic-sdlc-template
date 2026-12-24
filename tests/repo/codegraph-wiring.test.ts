import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanupTemps,
  makeFixtureRepo,
  tempDir,
  testEnv,
  testsRepoRoot,
} from "./codegraph-helpers.ts";

const root = testsRepoRoot();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

vi.setConfig({ testTimeout: 60_000 });

const NOT_BUILT =
  "Code graph not built yet: no stored graph is at a commit in the main checkout's history. Build one in the background with `bash scripts/team/codegraph.sh ensure` (about 7 minutes; the next answer picks it up), or in the foreground with `pnpm codegraph`.";
const TOOLS = [
  "find_symbol",
  "references",
  "callers",
  "callees",
  "implementations",
  "file_imports",
];
const CLAUDE_LINE =
  "- Who calls what, what implements what, and which files use a module (TypeScript in the packages/ and apps/ folders, when the project has them) are in the `codegraph` tools, built from the TypeScript language service at a recent commit of `main`; each answer names that commit and the files changed since.";

type Reply = {
  result: {
    serverInfo?: unknown;
    tools: { name: string }[];
    isError?: boolean;
    content: { text: string }[];
  };
};
type McpFile = { mcpServers: { codegraph: { type: string; command: string; args: string[] } } };
const mcp = () => JSON.parse(read(".mcp.json")) as McpFile;

const gitIn = (cwd: string, args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: testEnv(join(cwd, ".xdg-unused")),
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * What a committed file would pre-approve. Looks only at tracked files:
 * settings.json / settings.local.json anywhere, .mcp.json, and any *.json under a .claude/ folder.
 */
function preApprovals(repo: string): string[] {
  const out: string[] = [];
  const files = gitIn(repo, ["ls-files", "-z"]).split("\0").filter(Boolean);
  for (const rel of files) {
    // Case-folded: on a case-insensitive file system `.Claude/Settings.local.json` is the same file.
    const lower = rel.toLowerCase();
    const base = lower.split("/").pop() as string;
    const inClaude = `/${lower}`.includes("/.claude/") && base.endsWith(".json");
    const named =
      base === "settings.json" || base === "settings.local.json" || base === ".mcp.json";
    if (!(named || inClaude)) continue;
    let data: unknown;
    try {
      // The committed content (the index blob), not whatever the working tree holds now.
      // `:./` keeps a folder named like `0:x` from being read as an index stage.
      data = JSON.parse(gitIn(repo, ["show", `:./${rel}`]));
    } catch {
      out.push(`${rel}: does not parse`);
      continue;
    }
    const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    if (obj.enableAllProjectMcpServers === true) out.push(`${rel}: enableAllProjectMcpServers`);
    const enabled = obj.enabledMcpjsonServers;
    if (Array.isArray(enabled) && enabled.length > 0) out.push(`${rel}: enabledMcpjsonServers`);
    const allow = (obj.permissions as { allow?: unknown } | undefined)?.allow;
    if (Array.isArray(allow)) {
      for (const a of allow) {
        if (typeof a === "string" && a.startsWith("mcp__codegraph")) out.push(`${rel}: ${a}`);
      }
    }
  }
  return out;
}

afterAll(cleanupTemps);

describe(".mcp.json wiring", () => {
  it("registers the codegraph stdio server, and nothing else", () => {
    expect(mcp()).toStrictEqual({
      mcpServers: {
        codegraph: {
          type: "stdio",
          command: "node",
          args: ["scripts/team/codegraph/server.ts"],
        },
      },
    });
  });

  it("has the codegraph script in package.json running the builder", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts.codegraph).toBe("node scripts/team/codegraph/build.ts");
  });
});

describe("docs wiring", () => {
  it("has the codegraph line once, as a bullet inside CLAUDE.md's Routing section", () => {
    const lines = read("CLAUDE.md").split("\n");
    const start = lines.indexOf("## Routing (main session)");
    expect(start).toBeGreaterThan(0);
    const next = lines.findIndex((l, i) => i > start && l.startsWith("## "));
    const section = lines.slice(start, next);
    expect(section.filter((l) => l === CLAUDE_LINE)).toHaveLength(1);
    expect(lines.filter((l) => l === CLAUDE_LINE)).toHaveLength(1);
  });

  it("leaves the first 10 lines of CLAUDE.md free of the codegraph line", () => {
    const head = read("CLAUDE.md").split("\n").slice(0, 10).join("\n");
    expect(head).not.toContain("codegraph");
    expect(head).toMatch(/^# .+: conventions for every agent working in this repo\n/);
  });

  it("names ensure and pnpm codegraph in the process README, and CODEGRAPH_CALLS= in /build", () => {
    const readme = read("docs/process/README.md");
    expect(readme).toContain("scripts/team/codegraph.sh ensure");
    expect(readme).toContain("pnpm codegraph");
    expect(read(".claude/skills/build/SKILL.md")).toContain("CODEGRAPH_CALLS=");
  });
});

describe("the server starts from .mcp.json's own command", () => {
  let child: ChildProcess | null = null;
  afterEach(() => {
    child?.kill("SIGKILL");
    child = null;
  });

  it("lists exactly the six tools and answers find_symbol with the not-built text", async () => {
    const { command, args } = mcp().mcpServers.codegraph;
    const xdg = tempDir("cg-wiring-xdg-");
    const project = makeFixtureRepo({ install: false });
    const proc = spawn(command, args, {
      cwd: root,
      env: testEnv(xdg, { CLAUDE_PROJECT_DIR: project }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    child = proc;
    let buf = "";
    const waiting = new Map<number, (m: Reply) => void>();
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (d: string) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as { id?: number };
        if (typeof msg.id === "number") waiting.get(msg.id)?.(msg as Reply);
      }
    });
    const rpc = (id: number, method: string, params: unknown) =>
      new Promise<Reply>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 20_000);
        waiting.set(id, (m) => {
          clearTimeout(timer);
          resolve(m);
        });
        proc.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    const init = await rpc(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "wiring-test", version: "0" },
    });
    expect(init.result.serverInfo).toBeDefined();
    proc.stdin?.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    const list = await rpc(2, "tools/list", {});
    expect(list.result.tools.map((t) => t.name).sort()).toStrictEqual([...TOOLS].sort());
    const call = await rpc(3, "tools/call", { name: "find_symbol", arguments: { name: "Shape" } });
    expect(call.result.isError).toBeFalsy();
    expect(call.result.content[0]?.text).toBe(NOT_BUILT);
  });
});

describe("no committed file pre-approves the codegraph server (owner check)", () => {
  it("finds nothing in this repo", () => {
    expect(preApprovals(root)).toStrictEqual([]);
  });

  const planted: [string, string, string][] = [
    [
      "enableAllProjectMcpServers true",
      ".claude/settings.json",
      '{"enableAllProjectMcpServers": true}',
    ],
    [
      "a non-empty enabledMcpjsonServers",
      ".claude/settings.json",
      '{"enabledMcpjsonServers": ["codegraph"]}',
    ],
    [
      "an mcp__codegraph permission",
      ".claude/settings.json",
      '{"permissions": {"allow": ["mcp__codegraph__find_symbol"]}}',
    ],
    [
      "a settings.local.json inside .claude",
      ".claude/settings.local.json",
      '{"enableAllProjectMcpServers": true}',
    ],
    [
      "a settings.local.json outside .claude",
      "tools/settings.local.json",
      '{"enableAllProjectMcpServers": true}',
    ],
    [
      "a mixed-case .Claude/Settings.local.json",
      ".Claude/Settings.local.json",
      '{"enableAllProjectMcpServers": true}',
    ],
    [
      "an upper-case sub/.CLAUDE/SETTINGS.JSON",
      "sub/.CLAUDE/SETTINGS.JSON",
      '{"enabledMcpjsonServers": ["codegraph"]}',
    ],
    [
      "an upper-case SETTINGS.LOCAL.JSON outside .claude",
      "tools/SETTINGS.LOCAL.JSON",
      '{"permissions": {"allow": ["mcp__codegraph"]}}',
    ],
    [
      "another json under an upper-case .CLAUDE folder",
      ".CLAUDE/other.json",
      '{"enableAllProjectMcpServers": true}',
    ],
    ["an upper-case .MCP.JSON", ".MCP.JSON", '{"enableAllProjectMcpServers": true}'],
    [
      "a nested folder's settings.json",
      "sub/.claude/settings.json",
      '{"enabledMcpjsonServers": ["codegraph"]}',
    ],
    [
      "a settings.json outside .claude",
      "tools/settings.json",
      '{"permissions": {"allow": ["mcp__codegraph"]}}',
    ],
    ["another json under .claude", ".claude/other.json", '{"enableAllProjectMcpServers": true}'],
    ["a .mcp.json", ".mcp.json", '{"enableAllProjectMcpServers": true}'],
    ["a file that does not parse", ".claude/settings.json", "{not json"],
  ];

  function tempRepo(): string {
    const repo = tempDir("cg-preapprove-");
    gitIn(repo, ["init", "--quiet", "--initial-branch=main"]);
    return repo;
  }
  function write(repo: string, rel: string, text: string) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text);
  }

  it.each(planted)("reports %s once it is committed", (_name, rel, text) => {
    const repo = tempRepo();
    write(repo, rel, text);
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "--quiet", "-m", "plant"]);
    const found = preApprovals(repo);
    expect(found).toHaveLength(1);
    expect(found[0]?.startsWith(`${rel}:`)).toBe(true);
  });

  it("does not report the same keys in an untracked file", () => {
    const repo = tempRepo();
    write(repo, "README.md", "x\n");
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "--quiet", "-m", "base"]);
    write(repo, ".claude/settings.json", '{"enableAllProjectMcpServers": true}');
    write(repo, ".claude/settings.local.json", '{"enabledMcpjsonServers": ["codegraph"]}');
    expect(preApprovals(repo)).toStrictEqual([]);
  });

  it("reports a committed pre-approval even when the working-tree copy is clean", () => {
    const repo = tempRepo();
    write(repo, ".claude/settings.json", '{"enableAllProjectMcpServers": true}');
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "--quiet", "-m", "plant"]);
    write(repo, ".claude/settings.json", "{}");
    expect(preApprovals(repo)).toStrictEqual([".claude/settings.json: enableAllProjectMcpServers"]);
  });

  it("reads a folder named like an index stage (0:x) by its own content, not x's", () => {
    const repo = tempRepo();
    write(repo, "x/.claude/settings.json", "{}");
    write(repo, "0:x/.claude/settings.json", '{"enableAllProjectMcpServers": true}');
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "--quiet", "-m", "stage-like folder"]);
    expect(preApprovals(repo)).toStrictEqual([
      "0:x/.claude/settings.json: enableAllProjectMcpServers",
    ]);
  });

  it("does not report a clean committed file whose working-tree copy was edited to pre-approve", () => {
    const repo = tempRepo();
    write(repo, ".claude/settings.json", "{}");
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "--quiet", "-m", "clean"]);
    write(repo, ".claude/settings.json", '{"enableAllProjectMcpServers": true}');
    expect(preApprovals(repo)).toStrictEqual([]);
  });

  it("does not report harmless values (false flag, empty list, other permission)", () => {
    const repo = tempRepo();
    write(
      repo,
      ".claude/settings.json",
      '{"enableAllProjectMcpServers": false, "enabledMcpjsonServers": [], "permissions": {"allow": ["Bash(ls)", "mcp__other__x"]}}',
    );
    gitIn(repo, ["add", "."]);
    gitIn(repo, ["commit", "--quiet", "-m", "harmless"]);
    expect(preApprovals(repo)).toStrictEqual([]);
  });
});
