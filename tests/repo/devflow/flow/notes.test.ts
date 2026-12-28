import { describe, expect, it } from "vitest";
import { type Known, readNotes, type Wanted } from "../../../../scripts/devflow/flow/notes.ts";

const known: Known = {
  prompts: ["developer", "reviewer", "fix"],
  subjects: ["T3", "T4", "WP-101", "WP-101-T1", "M1"],
};
const wanted: Wanted = { role: "developer", prompt: "fix", subject: "T3" };
const F = "```";

const notes = (...sections: [string, string][]) =>
  `# Notes for every prompt: 20260105-demo\n\n${sections.map(([h, t]) => `## ${h}\n${t}\n`).join("\n")}`;
const read = (markdown: string | null, w: Wanted = wanted) => readNotes(markdown, known, w);
const problems = (markdown: string | null, w?: Wanted) => read(markdown, w).problems;

describe("the sections that fit one prompt", () => {
  const all = notes(
    ["T3 developer", "task with role"],
    ["T3", "task"],
    ["fix", "prompt"],
    ["developer", "role"],
    ["All", "all"],
    ["reviewer", "another role"],
    ["T4", "another task"],
    ["T3 reviewer", "another task with role"],
    ["M1", "a milestone"],
  );

  it("are pasted in the order All, role, prompt, task, task with role, and no others", () => {
    expect(read(all)).toEqual({
      text: "all\n\nrole\n\nprompt\n\ntask\n\ntask with role",
      problems: [],
    });
  });

  it("include those of the work package before those of its task", () => {
    const text = notes(["All", "all"], ["WP-101-T1", "task"], ["WP-101", "package"]);
    expect(read(text, { ...wanted, subject: "WP-101-T1" }).text).toBe("all\n\npackage\n\ntask");
  });

  it("paste a heading that is both a role and a prompt once", () => {
    const text = notes(["All", "all"], ["developer", "once"]);
    expect(read(text, { ...wanted, prompt: "developer" }).text).toBe("all\n\nonce");
  });

  it('leave out "none", and say "none" when that is all there is', () => {
    expect(read(notes(["All", "none"], ["T3", "task"])).text).toBe("task");
    expect(read(notes(["All", "none"])).text).toBe("none");
  });

  it("keep a subsection and a closed code block of a section", () => {
    const body = `### Sub\n${F}\ncode\n${F}`;
    expect(read(notes(["All", body]))).toEqual({ text: body, problems: [] });
  });
});

describe("what is wrong with notes.md", () => {
  it('says what to write when there is no file, and when "## All" is missing or empty', () => {
    const how = 'under "## All" write what every agent of this request must know, or the word none';
    expect(problems(null)).toEqual([`there is no notes.md: make it, and ${how}`]);
    for (const text of ["# Notes\n", notes(["T3", "task"]), notes(["All", "  \n"])]) {
      expect(problems(text), text).toEqual([`notes.md: "## All" is missing or empty: ${how}`]);
    }
  });

  it.each(["T33", "develper", "all", "T3 fix", "T3 reviewer now", "M2", "WP-102", "reviewer T3"])(
    'refuses "## %s", which fits nothing',
    (heading) => {
      expect(problems(notes(["All", "x"], [heading, "y"]))).toEqual([
        `notes.md: "## ${heading}" fits no role, prompt, task, work package or milestone`,
      ]);
    },
  );

  it("accepts a task, a work package and a milestone of the request, with and without a role", () => {
    const headings = ["T3", "WP-101", "M1", "M1 gate-checker", "WP-101-T1 reviewer"];
    const text = notes(["All", "x"], ...headings.map((h): [string, string] => [h, "y"]));
    expect(problems(text)).toEqual([]);
  });

  it("refuses a heading that is there twice", () => {
    expect(problems(notes(["All", "x"], ["T3", "y"], ["T3", "z"]))).toEqual([
      'notes.md: the heading "## T3" is there twice',
    ]);
  });

  it("refuses text before the first heading, but not the title", () => {
    expect(problems("Do as you like.\n## All\nx\n")).toEqual([
      'notes.md: text before the first "## " heading: Do as you like.',
    ]);
    expect(problems("# Title\n\n## All\nx\n")).toEqual([]);
  });

  it("refuses a fence that is not closed within its own section, also one closed later", () => {
    const text = notes(["All", `${F}\nx`], ["reviewer", `y\n${F}`]);
    expect(problems(text)).toEqual([
      'notes.md, "## All": a code fence is not closed in this section',
      'notes.md, "## reviewer": a code fence is not closed in this section',
    ]);
  });

  it("does not let a heading inside a fence hide from the checks", () => {
    expect(problems(notes(["All", `${F}\n## develper\n${F}`]))).toContain(
      'notes.md: "## develper" fits no role, prompt, task, work package or milestone',
    );
  });

  it.each([
    ["<!-- x", "a comment mark (<!-- or -->)"],
    ["x -->", "a comment mark (<!-- or -->)"],
    ["<![CDATA[", "<!["],
    ["[//]: # (", "[//]:"],
  ])("refuses %s in a pasted section and names the section", (body, what) => {
    expect(problems(notes(["All", "x"], ["T3", body]))).toEqual([
      `notes.md, "## T3": ${what} is not allowed`,
    ]);
    // Not in a section that this prompt does not get.
    expect(problems(notes(["All", "x"], ["T4", body]))).toEqual([]);
  });

  it("refuses more than 8000 characters for one prompt, counted over the pasted sections", () => {
    const half = "x".repeat(4000);
    expect(problems(notes(["All", half], ["T4", half], ["reviewer", half]))).toEqual([]);
    // 4000 + 2 between them + 3998 is exactly the limit.
    expect(problems(notes(["All", half], ["T3", "x".repeat(3998)]))).toEqual([]);
    expect(problems(notes(["All", half], ["T3", "x".repeat(3999)]))).toEqual([
      "notes.md: 8001 characters for this prompt, at most 8000 are allowed",
    ]);
  });

  it.each([" ## T3 reviewer", "  ## develper", "   ## T4", "\t## T4"])(
    "refuses the indented heading %j, and does not paste it",
    (heading) => {
      expect(problems(notes(["All", `x\n${heading}\ny`]))).toEqual([
        `notes.md: a heading must start at the margin: ${heading.trim()}`,
      ]);
    },
  );

  it.each(["a\u200Bb", "a\u202Eb", "a\x07b", "a\rb", "a\u2028b", "x\u200D"])(
    "refuses invisible and control characters in a pasted section: %j",
    (body) => {
      expect(problems(notes(["All", "x"], ["T3", body]))).toEqual([
        'notes.md, "## T3": an invisible or control character is not allowed',
      ]);
    },
  );

  it("does not count a zero-width space alone as filled", () => {
    expect(problems(notes(["All", "\u200B"]))).toContain(
      'notes.md, "## All": an invisible or control character is not allowed',
    );
  });

  it("allows a tab, Windows line ends and an emoji with a joiner", () => {
    const body = "a\tb \u{1F469}\u{1F3FD}\u200D\u{1F4BB}";
    expect(read(notes(["All", body]).replaceAll("\n", "\r\n"))).toEqual({
      text: body,
      problems: [],
    });
  });

  it.each([[`- ${F}\nx\n${F}`], [`1. ${F}\nx\n${F}`], [`> ${F}\nx\n${F}`]])(
    "refuses a fence that opens behind a list or quote mark: %j",
    (body) => {
      expect(problems(notes(["All", body]))).toEqual([
        'notes.md, "## All": a code fence must not open behind a list or quote mark',
      ]);
    },
  );

  it("refuses a fence that closes further left than it opens", () => {
    const why = 'notes.md, "## All": a code fence closes further left than it opens';
    expect(problems(notes(["All", `- item\n\n  ${F}\nx\n${F}`]))).toEqual([why]);
    // Indented alike, in a list item, is as it should be.
    expect(problems(notes(["All", `- item\n\n  ${F}\n  x\n  ${F}`]))).toEqual([]);
  });
});
