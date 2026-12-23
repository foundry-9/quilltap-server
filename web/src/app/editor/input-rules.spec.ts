import { undoKey } from "./editor-plugins";
import { press, shown, type, viewOf } from "./spec-harness";

function typed(markdown: string, text: string): string {
  const view = viewOf(markdown);
  type(view, text);
  const out = shown(view.state);
  view.destroy();
  return out;
}

describe("Markdown typed into the editor", () => {
  it("makes headings", () => {
    expect(typed("‸", "# Title")).toBe("# Title‸");
    expect(typed("‸", "### Title")).toBe("### Title‸");
  });

  it("makes a quote, and adds a line to the quote before", () => {
    expect(typed("‸", "> said")).toBe("> said‸");
    expect(typed("> one\n‸", "> two")).toBe("> one\n> two‸");
  });

  it("makes bullet lists, keeping the bullet typed", () => {
    expect(typed("‸", "- one")).toBe("- one‸");
    expect(typed("‸", "* one")).toBe("* one‸");
    expect(typed("‸", "+ one")).toBe("+ one‸");
  });

  it("makes a numbered list from the number typed", () => {
    expect(typed("‸", "3. one")).toBe("3. one‸");
  });

  it("makes a check list", () => {
    expect(typed("‸", "[ ] one")).toBe("- [ ] one‸");
    expect(typed("‸", "[x] one")).toBe("- [x] one‸");
  });

  it("joins a list beside it", () => {
    expect(typed("- one\n‸", "- two")).toBe("- one\n- two‸");
  });

  it("makes a code block, with its language", () => {
    expect(typed("‸", "``` x")).toBe("```\nx‸\n```");
    expect(typed("‸", "```js x")).toBe("```js\nx‸\n```");
  });

  it("does not fire away from the start of a block, or in a code block", () => {
    expect(typed("a‸", " # b")).toBe("a # b‸");
    expect(typed("```\n‸\n```", "# b")).toBe("```\n# b‸\n```");
  });

  it("formats on the closing delimiter", () => {
    expect(typed("‸", "a **b** c")).toBe("a **b** c‸");
    expect(typed("‸", "a _b_")).toBe("a _b_‸");
    expect(typed("‸", "a __b__")).toBe("a **b**‸");
    expect(typed("‸", "a `b`")).toBe("a `b`‸");
    expect(typed("‸", "a ~~b~~")).toBe("a ~~b~~‸");
    expect(typed("‸", "a ==b==")).toBe("a ==b==‸");
  });

  it("really formats: the text after is plain", () => {
    const view = viewOf("‸");
    type(view, "**b**");
    expect(
      view.state.doc.firstChild?.firstChild?.marks.map(
        (mark) => mark.type.name,
      ),
    ).toEqual(["bold"]);
    expect(view.state.doc.textContent).toBe("b");
    view.destroy();
  });

  it("leaves a single star alone: narration is literal text", () => {
    const view = viewOf("‸");
    type(view, "*waves*");
    expect(view.state.doc.textContent).toBe("*waves*");
    expect(view.state.doc.firstChild?.firstChild?.marks).toEqual([]);
    view.destroy();
  });

  it("does not make italic inside a word", () => {
    const view = viewOf("‸");
    type(view, "snake_case_name");
    expect(view.state.doc.textContent).toBe("snake_case_name");
    view.destroy();
  });

  it("makes a link on the closing bracket", () => {
    expect(typed("‸", "see [the map](https://example.test/map)")).toBe(
      "see [the map](https://example.test/map)‸",
    );
    const view = viewOf("‸");
    type(view, "[the map](https://example.test/map)");
    expect(view.state.doc.textContent).toBe("the map");
    view.destroy();
  });

  it("the first undo straight after takes the shortcut back and leaves what was typed", () => {
    const view = viewOf("‸");
    type(view, "# ");
    expect(view.state.doc.firstChild?.type.name).toBe("heading");
    // The shortcut is a step of its own in the history (`editor-plugins.ts` binds this on Mod-z).
    expect(undoKey(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.textContent).toBe("# ");
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    // The next takes the typing.
    expect(undoKey(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.textContent).toBe("");
    view.destroy();
  });

  it("Backspace straight after does not bring the typed marker back", () => {
    const view = viewOf("‸");
    type(view, "# ");
    press(view, "Backspace");
    expect(view.state.doc.textContent).toBe("");
    view.destroy();
  });
});
