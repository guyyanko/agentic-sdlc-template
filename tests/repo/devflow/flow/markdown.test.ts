import { describe, expect, it } from "vitest";
import {
  outsideCode,
  readable,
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
