import {
  applyDelimiter,
  indentListItem,
  insertBulletList,
  insertList,
  insertNumberedList,
  outdentListItem,
  prependParagraph,
  setBlockquote,
  setHeading,
  setParagraph,
  toggleCodeBlock,
  toggleFormat,
} from "./commands";
import { run } from "./spec-harness";

/**
 * Each command is checked by the Markdown it leaves: that is what React's
 * commands are for, and what a user's file gets.
 */
describe("editor commands", () => {
  describe("text formats", () => {
    it("makes the selection bold, italic, code", () => {
      expect(run("a ‸word‸ b", toggleFormat("bold"))).toBe("a ‸**word‸** b");
      expect(run("a ‸word‸ b", toggleFormat("italic"))).toBe("a ‸_word‸_ b");
      expect(run("a ‸word‸ b", toggleFormat("code"))).toBe("a ‸`word‸` b");
    });

    it("takes a format off text that has it", () => {
      expect(run("a **‸word‸** b", toggleFormat("bold"))).toBe("a ‸word‸ b");
    });
  });

  describe("block types", () => {
    it("makes a paragraph a heading and a heading a paragraph", () => {
      expect(run("Ti‸tle", setHeading("h2"))).toBe("## Ti‸tle");
      expect(run("## Ti‸tle", setParagraph)).toBe("Ti‸tle");
      expect(run("# Ti‸tle", setHeading("h3"))).toBe("### Ti‸tle");
    });

    it("makes every block of a selection a quote, one line each", () => {
      expect(run("o‸ne\ntw‸o\nthree", setBlockquote)).toBe(
        "> o‸ne\n> tw‸o\nthree",
      );
    });

    it("takes a list item out of its list, where it stood", () => {
      expect(run("- one\n- tw‸o\n- three", setHeading("h1"))).toBe(
        "- one\n# tw‸o\n- three",
      );
      expect(run("- on‸e\n- two", setHeading("h1"))).toBe("# on‸e\n- two");
      expect(run("- one\n- tw‸o", setBlockquote)).toBe("- one\n> tw‸o");
    });

    it("lifts an item of a nested list out of its lists first", () => {
      expect(run("- one\n    - tw‸o\n- three", setHeading("h1"))).toBe(
        "- one\n# tw‸o\n- three",
      );
    });
  });

  describe("the code block toggle", () => {
    it("with a caret, makes the block a code block and back", () => {
      expect(run("let x‸ = 1", toggleCodeBlock)).toBe("```\nlet x‸ = 1\n```");
      expect(run("```\nlet x‸ = 1\n```", toggleCodeBlock)).toBe("let x = 1‸");
    });

    it("with a selection, toggles inline code", () => {
      expect(run("a ‸word‸ b", toggleCodeBlock)).toBe("a ‸`word‸` b");
    });
  });

  describe("lists", () => {
    it("makes a paragraph a list item", () => {
      expect(run("on‸e", insertBulletList)).toBe("- on‸e");
      expect(run("on‸e", insertNumberedList)).toBe("1. on‸e");
      expect(run("on‸e", insertList("check"))).toBe("- [ ] on‸e");
    });

    it("makes each selected block an item of one list", () => {
      expect(run("o‸ne\ntwo\nthr‸ee", insertBulletList)).toBe(
        "- o‸ne\n- two\n- thr‸ee",
      );
    });

    it("joins the list before and the list after", () => {
      expect(run("- one\ntw‸o", insertBulletList)).toBe("- one\n- tw‸o");
      expect(run("tw‸o\n- three", insertBulletList)).toBe("- tw‸o\n- three");
      expect(run("- one\ntw‸o\n- three", insertBulletList)).toBe(
        "- one\n- tw‸o\n- three",
      );
    });

    it("does not join a list of another type", () => {
      expect(run("1. one\ntw‸o", insertBulletList)).toBe("1. one\n- tw‸o");
    });

    it("changes the type of the list the caret is in", () => {
      expect(run("- one\n- tw‸o", insertNumberedList)).toBe("1. one\n2. tw‸o");
      expect(run("1. one\n2. tw‸o", insertBulletList)).toBe("- one\n- tw‸o");
    });
  });

  describe("indent and outdent", () => {
    it("nests an item under the one before it", () => {
      // A document with no nested list is saved with React's default indent, two spaces.
      expect(run("- one\n- tw‸o", indentListItem)).toBe("- one\n  - tw‸o");
    });

    it("nests an item into the nested list beside it", () => {
      expect(run("- one\n    - two\n- thr‸ee", indentListItem)).toBe(
        "- one\n    - two\n    - thr‸ee",
      );
      // A list that is nothing but a nested list is saved flat, as React saves it.
      expect(run("- on‸e\n    - two", indentListItem)).toBe("- on‸e\n- two");
    });

    it("joins the nested lists on both sides", () => {
      expect(run("- a\n    - b\n- c‸\n    - d", indentListItem)).toBe(
        "- a\n    - b\n    - c‸\n    - d",
      );
    });

    it("lifts a first, a last and a middle item", () => {
      expect(run("- one\n    - tw‸o\n    - three", outdentListItem)).toBe(
        "- one\n- tw‸o\n    - three",
      );
      expect(run("- one\n    - two\n    - thr‸ee", outdentListItem)).toBe(
        "- one\n    - two\n- thr‸ee",
      );
      expect(run("- one\n    - a\n    - b‸\n    - c", outdentListItem)).toBe(
        "- one\n    - a\n- b‸\n    - c",
      );
    });

    it("nests every selected item", () => {
      expect(run("- one\n- t‸wo\n- thr‸ee", indentListItem)).toBe(
        "- one\n  - t‸wo\n  - thr‸ee",
      );
    });

    it("does nothing outside a list, and says it handled the key", () => {
      expect(run("pla‸in", indentListItem)).toBe("pla‸in");
      expect(run("pla‸in", outdentListItem)).toBe("pla‸in");
    });

    it("does nothing to an item of the outermost list on outdent", () => {
      expect(run("- on‸e", outdentListItem)).toBe("- on‸e");
    });
  });

  describe("roleplay delimiters", () => {
    const wrap = {
      kind: "wrap",
      delimiters: "*",
      name: "Narration",
      style: "x",
    } as never;

    it("wraps the selection and unwraps it", () => {
      expect(run("she ‸waves‸ back", applyDelimiter(wrap))).toBe(
        "she *waves*‸ back",
      );
      expect(run("she ‸*waves*‸ back", applyDelimiter(wrap))).toBe(
        "she waves‸ back",
      );
    });

    it("with a caret, inserts the pair and stands between", () => {
      expect(run("she ‸", applyDelimiter(wrap))).toBe("she *‸*");
    });

    it("toggles a line prefix on the block", () => {
      const prefix = {
        kind: "linePrefix",
        marker: "// ",
        name: "OOC",
        style: "x",
      } as never;
      expect(run("an as‸ide", applyDelimiter(prefix))).toContain("// an aside");
    });

    it("inserts a tag at the start of the block, the caret inside it", () => {
      const tag = {
        kind: "tagPrefix",
        open: "[",
        close: "]",
        name: "Speaker",
        style: "x",
      } as never;
      expect(run("hel‸lo", applyDelimiter(tag))).toBe("[‸]hello");
    });
  });

  it("prepends a paragraph and an empty one", () => {
    expect(run("dra‸ft", prependParagraph("Notice"))).toBe("Notice\n\ndra‸ft");
  });
});
