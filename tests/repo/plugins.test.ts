import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePrompts } from "../../scripts/devflow/flow/prompts.ts";

// The two outside plugins are pinned to audited commits. These tests keep the pins, the page that
// explains them and the decision log in step, and keep every agent from installing a plugin.

const root = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const UNSLOP_SHA = "896748a3220f50b16070b065941d9abba9e9b4f3";
const EGM_SHA = "c78ce56752ee0b15feacc182cb7cd92c4e58b0e8";

type Source = { source?: unknown; repo?: unknown; ref?: unknown };

/** True only for a GitHub source of one `owner/repo`, pinned to a full lowercase commit SHA. */
function isPinnedGithubSource(source: Source | undefined): boolean {
  if (source?.source !== "github") return false;
  if (typeof source.repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(source.repo)) return false;
  return typeof source.ref === "string" && /^[0-9a-f]{40}$/.test(source.ref);
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) out.push(...walk(rel));
    else if (name.endsWith(".md")) out.push(rel);
  }
  return out;
}

const KIT_DOCS = [
  "CLAUDE.md",
  "ORCHESTRATE.md",
  ...walk("docs/process"),
  ...walk(".claude/agents"),
  ...walk(".claude/skills"),
].filter((p) => existsSync(join(root, p)));

const INSTALL_COMMAND = /claude plugin (marketplace add|install)/;

const settings = JSON.parse(read(".claude/settings.json"));
const markets = settings.extraKnownMarketplaces as Record<
  string,
  { source: Source; autoUpdate: unknown }
>;

describe("the plugin pins in the shared settings", () => {
  it("declares exactly the heydamir and egm marketplaces, each a GitHub source pinned to a full commit SHA with auto-update off", () => {
    expect(Object.keys(markets).sort()).toEqual(["egm", "heydamir"]);
    expect(markets.heydamir?.source).toEqual({
      source: "github",
      repo: "heydamir/unslop",
      ref: UNSLOP_SHA,
    });
    expect(markets.egm?.source).toEqual({
      source: "github",
      repo: "google/elephant-goldfish-model",
      ref: EGM_SHA,
    });
    for (const m of Object.values(markets)) {
      expect(isPinnedGithubSource(m.source)).toBe(true);
      expect(m.autoUpdate).toBe(false);
    }
  });

  it("the pin helper rejects a branch, a tag, a short or uppercase SHA, a missing ref and a wildcard repo (positive control)", () => {
    const good = { source: "github", repo: "a/b", ref: UNSLOP_SHA };
    expect(isPinnedGithubSource(good)).toBe(true);
    expect(isPinnedGithubSource({ ...good, ref: "main" })).toBe(false);
    expect(isPinnedGithubSource({ ...good, ref: "v0.2.0" })).toBe(false);
    expect(isPinnedGithubSource({ ...good, ref: UNSLOP_SHA.slice(0, 7) })).toBe(false);
    expect(isPinnedGithubSource({ ...good, ref: UNSLOP_SHA.toUpperCase() })).toBe(false);
    expect(isPinnedGithubSource({ source: "github", repo: "a/b" })).toBe(false);
    expect(isPinnedGithubSource({ ...good, repo: "google/*" })).toBe(false);
    expect(isPinnedGithubSource({ ...good, source: "git" })).toBe(false);
  });

  it("pins heydamir and egm to the audited commits", () => {
    expect(markets.heydamir?.source.ref).toBe(UNSLOP_SHA);
    expect(markets.egm?.source.ref).toBe(EGM_SHA);
  });

  it("enables exactly unslop@heydamir and egm@egm, each from a declared marketplace, and turns off the vercel and swift-lsp plugins", () => {
    expect(settings.enabledPlugins).toEqual({
      "unslop@heydamir": true,
      "egm@egm": true,
      "vercel@claude-plugins-official": false,
      "swift-lsp@claude-plugins-official": false,
    });
    for (const [key, on] of Object.entries(settings.enabledPlugins)) {
      if (on === false) continue;
      expect(Object.keys(markets)).toContain(key.split("@")[1]);
    }
  });

  it("denies Unslop's scripts in the shared settings", () => {
    for (const rule of [
      "Bash(*scripts/snapshot.mjs*)",
      "Bash(*scripts/story.mjs*)",
      "Bash(node snapshot.mjs*)",
      "Bash(node story.mjs*)",
    ]) {
      expect(settings.permissions.deny).toContain(rule);
    }
  });
});

describe("the plugins page and the decision log", () => {
  it("carry the same two pinned SHAs as the settings", () => {
    for (const file of ["docs/process/plugins.md", "docs/decisions.md"]) {
      const text = read(file);
      expect(text, file).toContain(UNSLOP_SHA);
      expect(text, file).toContain(EGM_SHA);
    }
  });

  it("the page names the invocations, both scripts, the minimum version and the direction heading", () => {
    const page = read("docs/process/plugins.md");
    for (const needle of [
      "unslop:unslop",
      "/egm:egm-review",
      "snapshot.mjs",
      "story.mjs",
      "2.1.324",
      "## Direction",
    ]) {
      expect(page, needle).toContain(needle);
    }
  });
});

describe("where egm writes", () => {
  it("is one line in CLAUDE.md that points inside the git-ignored .build folder", () => {
    const lines = read("CLAUDE.md").match(/^EGM artifact directory: (\S+)$/gm) ?? [];
    expect(lines).toHaveLength(1);
    const dir = (lines[0] as string).replace("EGM artifact directory: ", "");
    expect(dir.startsWith(".build/")).toBe(true);
    expect(dir.split("/")).not.toContain("..");
    expect(read(".gitignore").split("\n")).toContain(".build/");
  });
});

describe("nothing installs a plugin for an agent", () => {
  const offenders = (docs: string[], read_: (p: string) => string) =>
    docs.filter((p) => p !== "docs/process/plugins.md" && INSTALL_COMMAND.test(read_(p)));

  it("no kit doc outside the plugins page contains a plugin install or marketplace add command", () => {
    expect(offenders(KIT_DOCS, read)).toEqual([]);
  });

  it("the check flags a doc that contains an install command (positive control)", () => {
    expect(offenders(["x.md"], () => "run claude plugin install foo")).toEqual(["x.md"]);
    expect(offenders(["x.md"], () => "run claude plugin marketplace add foo")).toEqual(["x.md"]);
  });

  it("the plugins page itself warns against marketplace add", () => {
    expect(read("docs/process/plugins.md")).toMatch(/Never use `claude plugin marketplace add`/);
  });
});

describe("the plugins in /build", () => {
  const prompts = read(".claude/skills/build/prompts.md");
  const protocol = read("docs/process/protocol.md");
  // Read with the same strict reader the `prompt` command uses: a problem in it throws here.
  const file = parsePrompts(prompts);
  const blocks = [...file.prompts.values()];
  const block = (name: string) => file.prompts.get(name)?.text ?? "";
  const egmWord = /\begm\b/i;
  const writesIntoRepo = (text: string) => /egm-(bootstrap|lite)/.test(text);

  it("pastes the Unslop paragraph only into developer prompts, and the designer prompt asks for the skill", () => {
    const para = file.paragraphs.get("UNSLOP") ?? "";
    for (const needle of ["unslop:unslop", "snapshot.mjs", "docs/process/plugins.md"]) {
      expect(para, needle).toContain(needle);
    }
    expect(block("developer")).toContain("<UNSLOP>");
    for (const { name, role, same, text } of blocks) {
      if (role === "developer" && !same) expect(text, name).toContain("<UNSLOP>");
      else expect(text, name).not.toContain("<UNSLOP");
    }
    expect(block("design")).toContain("unslop:unslop");
    expect(block("design")).toContain("## Direction");
  });

  it("has a lead-planner variant that reads the egm report from the request folder", () => {
    expect(file.prompts.get("plan-egm")?.role).toBe("lead-planner");
    expect(block("plan-egm")).toContain("A person ran an egm review of this plan.");
    expect(block("plan-egm")).toContain("<REQ_DIR>/egm-review.md");
    expect(block("plan-egm")).toContain("## egm review");
    const layout = protocol.match(/```\n(\.build\/requests\/<id>\/\n[\s\S]*?)\n```/)?.[1] ?? "";
    expect(layout).toMatch(/^ {2}egm-review\.md /m);
  });

  it("leaves egm to a person", () => {
    const sizes = read(".claude/skills/build/sizes.md");
    expect(sizes).toContain("/egm:egm-review");
    expect(sizes).toContain(".build/egm/");
    const section6 = protocol.slice(protocol.indexOf("## 6."), protocol.indexOf("## 7."));
    expect(section6).toContain("egm");
    expect(section6).toContain("3");
    expect(read("ORCHESTRATE.md")).toContain("egm");
    for (const { name, text } of blocks) {
      if (name !== "plan-egm") expect(text, name).not.toMatch(egmWord);
    }
    for (const [name, text] of file.paragraphs) expect(text, name).not.toMatch(egmWord);
  });

  it("never names the egm skills that write into the repo", () => {
    const offenders = KIT_DOCS.filter(
      (p) => p !== "docs/process/plugins.md" && writesIntoRepo(read(p)),
    );
    expect(offenders).toEqual([]);
    const page = read("docs/process/plugins.md");
    expect(page).toContain("egm-bootstrap");
    expect(page).toContain("egm-lite");
  });

  it("asks the first-version designer variant for the skill and the direction section", () => {
    const variant = block("design-first-version");
    expect(variant).toContain("unslop:unslop");
    expect(variant).toContain("## Direction");
  });

  it("mentions egm in no fenced text except the lead-planner variant after a person-run review", () => {
    const fenced = [...prompts.matchAll(/\n```\n([\s\S]*?)\n```/g)].map((m) => m[1] as string);
    const withEgm = fenced.filter((b) => egmWord.test(b));
    expect(withEgm).toHaveLength(1);
    expect(withEgm[0]).toContain("A person ran an egm review of this plan");
  });

  it("keeps egm person-run and counted as all 3 heavy agents, and bans it in loop mode", () => {
    const section6 = protocol.slice(protocol.indexOf("## 6."), protocol.indexOf("## 7."));
    const bullet = section6.split("\n").find((l) => l.startsWith("- An egm review")) ?? "";
    expect(bullet).toContain("counts as all 3 heavy agents");
    const orch = read("ORCHESTRATE.md");
    expect(orch).toContain("counts as all 3");
    expect(orch).toContain("Never offer an egm review in loop mode");
    expect(orch).toContain("`**Skills:**` line names `unslop:unslop`");
    const sizes = read(".claude/skills/build/sizes.md");
    expect(sizes).toContain("**An egm review (person-run).**");
    expect(sizes).toContain("1. Tell the person");
    expect(sizes).toContain("Launch nothing heavy until the person says it is done");
    expect(sizes).toContain("**Screen tasks.**");
    expect(sizes.match(/see the rules above/g)?.length).toBe(3);
    const step = (heading: string, n: number) =>
      sizes
        .slice(sizes.indexOf(heading))
        .split("\n")
        .find((l) => l.startsWith(`${n}. `)) ?? "";
    const defStep6 = step("## Product definition", 6);
    expect(defStep6).toContain("Ask for an egm review and wait");
    expect(defStep6).toContain('"egm review done" or an explicit skip');
    expect(defStep6).not.toMatch(/offer/i);
    expect(step("## Medium", 4)).toContain("If the person asks for an egm review");
    expect(step("## Large", 3)).toContain("Offer an egm review first");
    const block = sizes.slice(sizes.indexOf("**An egm review"), sizes.indexOf("**Retries.**"));
    expect(block).toContain("Required ask for the stack plan");
    expect(block).toContain("never in loop mode");
    expect(block).toContain("`waiting_go`");
    expect(block).toContain("in loop mode nothing is offered or asked");
    expect(block).toContain("the ask happens in the next interactive session");
    expect(block).toContain("or says explicitly to skip it;");
    expect(block).toContain(
      'For the stack plan, go on only after the person says "egm review done"',
    );
    expect(block).toContain("if the person declines, go on");
    expect(read("docs/process/plugins.md")).toContain(
      'waits for "egm review done" or an explicit skip',
    );
    const skill = read(".claude/skills/build/SKILL.md");
    expect(skill).toContain("never run an egm skill");
    expect(skill).toContain("unslop not installed");
    expect(skill).toContain("install steps of `docs/process/plugins.md`");
    expect(read("docs/process/plugins.md")).toContain("\n## Installing on a builder's computer\n");
    expect(prompts).toContain("Paste UNSLOP into the developer prompt");
  });

  it("the plugins page marks egm-bootstrap and egm-lite as not used", () => {
    expect(read("docs/process/plugins.md")).toMatch(
      /\*\*Not used:\*\* egm-bootstrap[^\n]*egm-lite/,
    );
  });

  it("the parser finds all seven roles and the egm checks fire on known-bad input (positive control)", () => {
    expect([...new Set(blocks.map((b) => b.role))].sort()).toEqual([
      "developer",
      "gate-checker",
      "lead-planner",
      "product-manager",
      "product-walker",
      "reviewer",
      "ux-designer",
    ]);
    expect(writesIntoRepo("run egm-lite now")).toBe(true);
    expect(writesIntoRepo("segment")).toBe(false);
    expect(egmWord.test("run egm now")).toBe(true);
    expect(egmWord.test("a segment")).toBe(false);
  });
});
