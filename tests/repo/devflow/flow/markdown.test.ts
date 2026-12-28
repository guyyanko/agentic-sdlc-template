import { describe, expect, it } from "vitest";
import {
  findSection,
  outsideCode,
  readable,
  sections,
  templateSlot,
  withoutFences,
} from "../../../../scripts/devflow/flow/markdown.ts";

describe("withoutFences", () => {
  it.each(["```", "~~~", "````", "- ```", "1. ```", "2) ~~~", "* - ```"])(
    "takes out a block that opens with %j",
    (open) => {
      const fence = /[`~]+$/.exec(open)?.[0] as string;
      expect(withoutFences(`a\n${open}\nhidden\n  ${fence}\nb`, false)).toBe("a\nb");
    },
  );

  it("keeps a block that is not closed only when asked to", () => {
    expect(withoutFences("a\n```\nb", true)).toBe("a\n```\nb");
    expect(withoutFences("a\n```\nb", false)).toBe("a");
  });

  it("does not close a block with a shorter or another fence", () => {
    expect(withoutFences("````\n```\n~~~~\nhidden\n````\nb", false)).toBe("b");
  });

  it("does not take a dash or a number alone for a fence", () => {
    expect(withoutFences("- a\n1. b\n-``` c ```", false)).toBe("- a\n1. b\n-``` c ```");
  });
});

describe("readable", () => {
  it("leaves out comments, fences and indented lines, and keeps the rest", () => {
    const text = "a <!-- x --> b\n```\nc\n```\n    d\n\te\nf\n<!-- g\nh";
    expect(readable(text)).toBe("a  b\nf\n");
  });
});

describe("outsideCode", () => {
  it("takes out fences and inline code, but not a fence that is not closed", () => {
    expect(outsideCode("`a` b ``c ` d``\n```\ne\n```")).toBe("  b  ");
    expect(outsideCode("```\nf <g h>")).toContain("<g h>");
  });
});

describe("templateSlot", () => {
  it.each(["<one line>", "<a|b>", "<one\nline>"])("finds %j", (slot) => {
    expect(templateSlot(`x ${slot} y`)).toBe(slot);
  });

  it.each(["<word>", "<!-- a b -->", "a < b and c > d", "<a\n\nb>"])("finds none in %j", (text) => {
    expect(templateSlot(text)).toBeUndefined();
  });
});

describe("sections", () => {
  const text = [
    "# Title",
    "intro",
    "## Summary ##",
    "a",
    "### Detail",
    "b",
    "```",
    "## not a heading",
    "# nor this",
    "```",
    "- ~~~",
    "  ## hidden in a list",
    "  ~~~",
    "",
    "## Tasks",
    "c",
    "# Part two",
    "d",
    "## Last",
    "```",
    "## never closed",
  ].join("\n");

  it("takes level 2 headings outside code, and ends one at the next of level 1 or 2", () => {
    const all = sections(text);
    expect(all.map((s) => s.heading)).toEqual(["Summary", "Tasks", "Last"]);
    expect(all[0]?.text).toBe(
      "## Summary ##\na\n### Detail\nb\n```\n## not a heading\n# nor this\n```\n- ~~~\n  ## hidden in a list\n  ~~~",
    );
    expect(all[1]?.text).toBe("## Tasks\nc");
    expect(all[2]?.text).toBe("## Last\n```\n## never closed");
  });

  it("reads CRLF lines and does not take ##x or a deeply indented line for a heading", () => {
    expect(sections("## A\r\n##x\r\n    ## B\r\n").map((s) => s.text)).toEqual([
      "## A\n##x\n    ## B",
    ]);
  });
});

describe("findSection", () => {
  const all = sections(
    [
      "## 9. Verify, specialists",
      "## 90. Later",
      "## 9.1 Sub",
      "## Tasks",
      "## Test quality",
      "## `main` rules",
    ].join("\n"),
  );
  const found = (wanted: string) => findSection(all, wanted).map((s) => s.heading);

  it("finds a number as the whole number of a heading, not 90 or 9.1", () => {
    expect(found("9")).toEqual(["9. Verify, specialists"]);
    expect(found("9.")).toEqual(["9. Verify, specialists"]);
    expect(found("90")).toEqual(["90. Later"]);
    expect(found("1")).toEqual([]);
  });

  it("finds the start of the words in any case, with or without the number and code marks", () => {
    expect(found("VERIFY, spec")).toEqual(["9. Verify, specialists"]);
    expect(found("9. ver")).toEqual(["9. Verify, specialists"]);
    expect(found("main")).toEqual(["`main` rules"]);
    expect(found("ubs")).toEqual([]);
  });

  it("returns every match, and none for an empty wish", () => {
    expect(found("t")).toEqual(["Tasks", "Test quality"]);
    expect(found(" ")).toEqual([]);
  });
});
