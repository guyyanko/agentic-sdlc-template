import { describe, expect, it } from "vitest";
import { appendSection, getSection } from "../../../../scripts/devflow/linear/sections.ts";

const DOCS = ["Spec", "Design", "Plan", "Handoff"];

describe("getSection", () => {
  it("returns everything when a document section starts with another heading", () => {
    const comment = "## Plan\n## Summary\nshort\n\n## Tasks\none\n";
    expect(getSection(comment, "Plan", DOCS)).toBe(comment.trimEnd());
  });

  it("ends a document section at the next document section", () => {
    const text = "## Spec\na\n## Summary\nb\n## Plan\nc\n";
    expect(getSection(text, "Spec", DOCS)).toBe("## Spec\na\n## Summary\nb");
    expect(getSection(text, "Plan", DOCS)).toBe("## Plan\nc");
  });

  it("ends any other section at the next # or ## line, not at ###", () => {
    const text = "## Summary\na\n### Deeper\nb\n# Top\nc\n## Notes\nd\n## Last\ne";
    expect(getSection(text, "Summary", DOCS)).toBe("## Summary\na\n### Deeper\nb");
    expect(getSection(text, "Notes", DOCS)).toBe("## Notes\nd");
  });

  it("ignores a ## Plan line inside a code fence", () => {
    const text = "```md\n## Plan\nfake\n```\n~~~~\n## Plan\n~~~\n~~~~\n## Plan\nreal";
    expect(getSection(text, "Plan", DOCS)).toBe("## Plan\nreal");
  });

  it("does not end a section at a heading inside a code fence", () => {
    const text = "## Notes\n```\n## Other\n```\nmore";
    expect(getSection(text, "Notes", DOCS)).toBe(text);
  });

  it("ignores case, in the text and in what is asked", () => {
    expect(getSection("## PLAN\nx", "plan", DOCS)).toBe("## PLAN\nx");
    expect(getSection("## plan\nx\n## sPEC\ny", "Plan", DOCS)).toBe("## plan\nx");
  });

  it("reads headings with spaces and closing # marks around the name", () => {
    for (const line of ["## Plan", "##\tPlan  ", "  ## Plan ##  ", "## Plan #"]) {
      expect(getSection(`${line}\nx`, "Plan", DOCS), line).toBe(`${line}\nx`);
    }
    expect(getSection("##Plan\nx", "Plan", DOCS)).toBeNull();
    expect(getSection("## Plan#\nx", "Plan", DOCS)).toBeNull();
  });

  it("reads a line with 200,000 spaces in a heading in well under the time square work needs", () => {
    const wide = `## a${" ".repeat(200_000)}b`;
    const from = performance.now();
    expect(getSection(`${wide}\n## Plan\nx`, "Plan", DOCS)).toBe("## Plan\nx");
    expect(performance.now() - from).toBeLessThan(2000);
  }, 60_000);

  it("gives null for a missing section", () => {
    expect(getSection("## Planning\n#Plan\n### Plan", "Plan", DOCS)).toBeNull();
  });
});

describe("appendSection", () => {
  const added = "## Plan\nnew\n";

  it.each([
    ["text", "text\n\n"],
    ["text\n", "text\n\n"],
    ["text\n\n", "text\n\n"],
    ["a\r\nb\r\n", "a\r\nb\r\n\n"],
    ["a\r\n\r\n", "a\r\n\r\n"],
    ["", ""],
  ])("keeps %j byte for byte and leaves one blank line", (before, start) => {
    expect(appendSection(before, added)).toBe(`${start}${added}`);
    expect(appendSection(before, `\n\n${added}`)).toBe(`${start}${added}`);
  });

  it("refuses a section that is there already, whatever the case", () => {
    expect(() => appendSection("## PLAN\nold", added)).toThrow(
      expect.objectContaining({
        name: "Refusal",
        message: 'the section "## plan" is there already',
      }),
    );
  });

  it("adds it when the only such line is inside a code fence", () => {
    const before = "```\n## Plan\n```\n";
    expect(appendSection(before, added)).toBe(`${before}\n${added}`);
  });

  it("refuses text that does not start with a ## line", () => {
    expect(() => appendSection("a", "no heading")).toThrow("must start with");
    expect(() => appendSection("a", "# Plan")).toThrow("must start with");
  });

  it("refuses to add inside a code block left open", () => {
    expect(() => appendSection("```\ncode", added)).toThrow("inside a code block");
  });
});
