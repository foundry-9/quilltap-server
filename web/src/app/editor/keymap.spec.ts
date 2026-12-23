import { AllSelection } from "prosemirror-state";

import { setHeading } from "./commands";
import { escapeCodeBlock } from "./keymap";
import { press, run, shown, type, viewOf } from "./spec-harness";

function after(
  markdown: string,
  key: string,
  init: KeyboardEventInit = {},
): string {
  const view = viewOf(markdown);
  press(view, key, init);
  const out = shown(view.state);
  view.destroy();
  return out;
}

describe("editor keys", () => {
  describe("Enter", () => {
    it("splits a paragraph", () => {
      expect(after("one‸two", "Enter")).toBe("one\n‸two");
    });

    it("goes on from the end of a heading in a paragraph", () => {
      const view = viewOf("# Title‸");
      press(view, "Enter");
      type(view, "x");
      expect(shown(view.state)).toBe("# Title\nx‸");
    });

    it("keeps the rest of a heading a heading", () => {
      expect(after("# Ti‸tle", "Enter")).toBe("# Ti\n# ‸tle");
    });

    it("opens a paragraph above a heading from its start", () => {
      expect(after("# ‸Title", "Enter")).toBe("\n# ‸Title");
    });

    it("goes on from a quote in a paragraph", () => {
      expect(after("> one‸two", "Enter")).toBe("> one\n‸two");
    });

    it("adds an item to a list, unchecked in a check list", () => {
      expect(after("- one‸", "Enter")).toBe("- one\n- ‸");
      expect(after("- [x] one‸", "Enter")).toBe("- [x] one\n- [ ] ‸");
    });

    it("ends an outermost list from an empty item", () => {
      const view = viewOf("- one‸");
      press(view, "Enter");
      press(view, "Enter");
      type(view, "x");
      expect(shown(view.state)).toBe("- one\nx‸");
    });

    it("leaves a nested list from an empty item", () => {
      const view = viewOf("- one\n    - two‸");
      press(view, "Enter");
      press(view, "Enter");
      type(view, "x");
      expect(shown(view.state)).toBe("- one\n    - two\n- x‸");
    });

    it("adds a line to a code block, with the tabs of the line before", () => {
      expect(after("```\n\tone‸\n```", "Enter")).toBe("```\n\tone\n\t‸\n```");
    });

    it("leaves a code block that ends in two empty lines", () => {
      const view = viewOf("```\none‸\n```");
      press(view, "Enter");
      press(view, "Enter");
      press(view, "Enter");
      type(view, "x");
      expect(shown(view.state)).toBe("```\none\n```\nx‸");
    });
  });

  describe("the composer's code block escape", () => {
    it("leaves the block from a blank last line, removing that line only", () => {
      expect(run("```\none\n‸\n```", escapeCodeBlock)).toBe("```\none\n```\n‸");
      expect(run("```\none\n\n  ‸\n```", escapeCodeBlock)).toBe(
        "```\none\n\n```\n‸",
      );
    });

    it("does not fire on a line with text, or on a one-line block", () => {
      expect(run("```\none\ntwo‸\n```", escapeCodeBlock)).toBeNull();
      expect(run("```\n‸\n```", escapeCodeBlock)).toBeNull();
    });
  });

  it("Shift+Enter breaks the line inside the block", () => {
    expect(after("> one‸two", "Enter", { shiftKey: true })).toBe(
      "> one\n> ‸two",
    );
    expect(after("```\none‸\n```", "Enter", { shiftKey: true })).toBe(
      "```\none\n‸\n```",
    );
  });

  describe("Backspace at the start of a block", () => {
    it("first in the document, makes a quote and a code block a paragraph and leaves a heading a heading", () => {
      expect(after("> ‸said", "Backspace")).toBe("‸said");
      expect(after("```\n‸code\n```", "Backspace")).toBe("‸code");
      expect(after("# ‸Title", "Backspace")).toBe("# ‸Title");
    });

    it("joins the block to the end of the block before it, which keeps its type", () => {
      expect(after("one\n# ‸Title", "Backspace")).toBe("one‸Title");
      expect(after("# one\n> ‸said", "Backspace")).toBe("# one‸said");
      expect(after("- one\n    - two\n## ‸Title", "Backspace")).toBe(
        "- one\n    - two‸Title",
      );
      expect(after("```\none\n```\n‸two", "Backspace")).toBe(
        "```\none‸two\n```",
      );
    });

    it("after a blank line, takes the blank line and leaves the block what it is", () => {
      expect(after("one\n\n# ‸Title", "Backspace")).toBe("one\n# ‸Title");
    });

    it("does nothing after a table", () => {
      const table = "| a   | b   |\n| --- | --- |\n| c   | d   |";
      expect(after(`${table}\n‸text`, "Backspace")).toBe(`${table}\n‸text`);
    });

    it("lifts a nested item, and takes an outermost item out of its list", () => {
      expect(after("- one\n    - ‸two", "Backspace")).toBe("- one\n- ‸two");
      expect(after("- one\n- ‸two\n- three", "Backspace")).toBe(
        "- one\n‸two\n- three",
      );
    });
  });

  describe("Tab", () => {
    it("nests and lifts in a list", () => {
      expect(after("- one\n- tw‸o", "Tab")).toBe("- one\n  - tw‸o");
      expect(after("- one\n    - tw‸o", "Tab", { shiftKey: true })).toBe(
        "- one\n- tw‸o",
      );
    });

    it("is left to the browser outside a list", () => {
      const view = viewOf("pla‸in");
      expect(press(view, "Tab")).toBe(false);
      view.destroy();
    });
  });

  it("answers the bold and italic chords", () => {
    expect(after("a ‸word‸ b", "b", { ctrlKey: true })).toBe("a ‸**word‸** b");
    expect(after("a ‸word‸ b", "i", { ctrlKey: true })).toBe("a ‸_word‸_ b");
  });

  describe("a selection that runs from one block into another", () => {
    it("Backspace keeps the first block and puts the caret where the selection began", () => {
      expect(after("# a‸b\nc‸d", "Backspace")).toBe("# a‸d");
      expect(after("- a‸b\n- c‸d\n    - x\n- e", "Backspace")).toBe(
        "- a‸d\n    - x\n- e",
      );
    });

    it("Delete does the same", () => {
      expect(after("a‸b\n- c‸d\n- e", "Delete")).toBe("a‸d\n- e");
    });

    it("Enter splits where the selection began", () => {
      expect(after("# a‸b\nc‸d", "Enter")).toBe("# a\n# ‸d");
    });

    it("typing replaces it in the first block", () => {
      const view = viewOf("- a‸b\n\n## c‸d");
      type(view, "x");
      expect(shown(view.state)).toBe("- ax‸d");
      view.destroy();
    });

    it("Backspace over the whole document leaves one empty paragraph", () => {
      const view = viewOf("# ‸ab\n- c‸");
      press(view, "Backspace");
      expect(view.state.doc.childCount).toBe(1);
      expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
      expect(view.state.doc.textContent).toBe("");
      view.destroy();
    });

    it("Select All then Backspace leaves one empty paragraph, and typing over it keeps the first block", () => {
      const cleared = viewOf("# ab\n- c");
      cleared.dispatch(
        cleared.state.tr.setSelection(new AllSelection(cleared.state.doc)),
      );
      press(cleared, "Backspace");
      expect(cleared.state.doc.childCount).toBe(1);
      expect(cleared.state.doc.firstChild?.type.name).toBe("paragraph");
      cleared.destroy();
      const typed = viewOf("# ab\n- c");
      typed.dispatch(
        typed.state.tr.setSelection(new AllSelection(typed.state.doc)),
      );
      type(typed, "x");
      expect(shown(typed.state)).toBe("# x‸");
      typed.destroy();
    });

    it("one undo brings it all back", () => {
      const view = viewOf("# a‸b\nc‸d");
      press(view, "Backspace");
      press(view, "z", { ctrlKey: true });
      expect(shown(view.state).replace(/‸/g, "")).toBe("# ab\ncd");
      view.destroy();
    });
  });

  describe("Tab in a table", () => {
    const TABLE = "| a | b |\n| --- | --- |\n| c | d |";

    it("goes to the end of the next cell, and on to the next row", () => {
      const view = viewOf(TABLE.replace("a", "a‸"));
      press(view, "Tab");
      type(view, "1");
      press(view, "Tab");
      type(view, "2");
      expect(view.state.doc.textContent).toBe("ab1c2d");
      view.destroy();
    });

    it("Shift+Tab goes to the end of the cell before", () => {
      const view = viewOf(TABLE.replace("d", "d‸"));
      press(view, "Tab", { shiftKey: true });
      type(view, "1");
      expect(view.state.doc.textContent).toBe("abc1d");
      view.destroy();
    });

    it("from the last cell of a table that ends the document, makes a paragraph to go to", () => {
      const view = viewOf(TABLE.replace("d", "d‸"));
      expect(press(view, "Tab")).toBe(true);
      expect(view.state.doc.childCount).toBe(2);
      expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
      expect(view.state.selection.$from.parent).toBe(view.state.doc.lastChild);
      view.destroy();
    });

    it("from the last cell goes to the start of the block after, when there is one", () => {
      const view = viewOf(`${TABLE.replace("d", "d‸")}\n\nafter`);
      const blocks = view.state.doc.childCount;
      press(view, "Tab");
      type(view, "x");
      expect(view.state.doc.childCount).toBe(blocks);
      expect(
        view.state.doc.child(1).textContent +
          view.state.doc.lastChild?.textContent,
      ).toBe("xafter");
      view.destroy();
    });

    it("is left alone with a selection", () => {
      const view = viewOf(TABLE.replace("a", "‸a‸"));
      expect(press(view, "Tab")).toBe(false);
      view.destroy();
    });
  });

  describe("a block made from a nested list item", () => {
    it("is drawn at its depth, and Backspace at its start takes a level off before it joins anything", () => {
      const view = viewOf("- a\n    - ‸b\n- c");
      setHeading("h2")(view.state, view.dispatch, view);
      const heading = view.dom.querySelector("h2") as HTMLElement;
      expect(heading.style.paddingInlineStart).toContain("1 *");
      press(view, "Backspace");
      expect(shown(view.state)).toBe("- a\n## ‸b\n- c");
      expect(
        (view.dom.querySelector("h2") as HTMLElement).style.paddingInlineStart,
      ).toBe("");
      view.destroy();
    });
  });

  describe("the format that is on", () => {
    it("goes with the caret over Enter", () => {
      const view = viewOf("**on‸e**");
      press(view, "Enter");
      type(view, "x");
      expect(shown(view.state)).toBe("**on**\n**x‸e**");
      view.destroy();
    });

    it("is the format of where the caret lands after a selection is deleted", () => {
      const view = viewOf("a **‸bold‸** b");
      press(view, "Backspace");
      type(view, "x");
      expect(shown(view.state)).toBe("a x‸ b");
      view.destroy();
    });
  });
});
