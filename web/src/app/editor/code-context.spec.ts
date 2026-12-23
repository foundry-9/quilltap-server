import type { Node as PMNode } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";

import { isInCodeContext, runBeforeCaret } from "./code-context";
import { editorSchema as S } from "./schema";

/**
 * The shared code-context guard, the port of React's `$isInCodeContext`
 * (landed with bug 63). Both typing aids bail through this predicate; the bug
 * happened because two plugins kept their own bail lists and one was wrong.
 */

const code = S.marks["code"].create();
const bold = S.marks["bold"].create();

/** A state over one block, the caret at `offset` within it. */
function stateAt(block: PMNode, offset: number): EditorState {
  const doc = S.node("doc", null, [block]);
  const state = EditorState.create({ doc });
  return state.apply(
    state.tr.setSelection(TextSelection.create(doc, 1 + offset)),
  );
}

const paragraph = (...children: PMNode[]) =>
  S.node("paragraph", null, children);

describe("isInCodeContext", () => {
  it("is false in ordinary prose", () => {
    expect(isInCodeContext(stateAt(paragraph(S.text("hello there")), 5))).toBe(
      false,
    );
  });

  it("is true inside a fenced code block, though it is a text block like any other", () => {
    const state = stateAt(
      S.node("code_block", null, [S.text("const fn = 1")]),
      4,
    );
    expect(state.selection.$from.parent.isTextblock).toBe(true);
    expect(isInCodeContext(state)).toBe(true);
  });

  it("is true inside an inline code run, and at its end", () => {
    const block = paragraph(S.text("fn", [code]), S.text(" and prose"));
    expect(isInCodeContext(stateAt(block, 1))).toBe(true);
    expect(isInCodeContext(stateAt(block, 2))).toBe(true);
  });

  it("is false in the prose that follows an inline code run", () => {
    expect(
      isInCodeContext(
        stateAt(paragraph(S.text("fn", [code]), S.text(" and prose")), 8),
      ),
    ).toBe(false);
  });

  it("is false at the end of prose that inline code follows", () => {
    expect(
      isInCodeContext(
        stateAt(paragraph(S.text("call "), S.text("fn", [code])), 5),
      ),
    ).toBe(false);
  });

  it("does not consult a format armed for the next character, as React does not", () => {
    const base = stateAt(paragraph(S.text("hello")), 5);
    const armed = base.apply(base.tr.addStoredMark(code));
    expect(isInCodeContext(armed)).toBe(false);
  });
});

describe("runBeforeCaret", () => {
  const run = (block: PMNode, offset: number) =>
    runBeforeCaret(stateAt(block, offset).selection.$from);

  it("reads the caret’s text node up to the caret", () => {
    expect(run(paragraph(S.text("hello there")), 5)).toEqual({
      text: "hello",
      marks: [],
      atEnd: false,
    });
    expect(run(paragraph(S.text("hello")), 5)).toEqual({
      text: "hello",
      marks: [],
      atEnd: true,
    });
  });

  it("gives the run before the caret where two runs meet", () => {
    const found = run(paragraph(S.text("bold", [bold]), S.text(" plain")), 4);
    expect(found?.text).toBe("bold");
    expect(found?.atEnd).toBe(true);
    expect(found?.marks).toEqual([bold]);
  });

  it("stops at a line break and at a chip", () => {
    const broken = paragraph(
      S.text("one"),
      S.node("line_break"),
      S.text("two"),
    );
    expect(run(broken, 7)?.text).toBe("two");
    const chipped = paragraph(
      S.node("doc_ref", { uri: "qtap://notes/plan.md", displayName: "plan" }),
      S.text("two"),
    );
    expect(run(chipped, 4)?.text).toBe("two");
  });

  it("is null where no text precedes the caret", () => {
    expect(run(paragraph(), 0)).toBeNull();
    expect(
      run(paragraph(S.text("one"), S.node("line_break"), S.text("two")), 4),
    ).toBeNull();
  });
});
