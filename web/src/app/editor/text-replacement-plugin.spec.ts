import { history, undo } from "prosemirror-history";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, TextSelection, type Plugin } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import type { TextReplacementRule } from "@/lib/schemas/text-replacement.types";
import { compileRules, type CompiledRules } from "@/lib/text-replacement/rules";

import { editorSchema as S } from "./schema";
import { textReplacementPlugin } from "./text-replacement-plugin";

/**
 * Text replacement as typed: React's
 * `__tests__/unit/components/chat/lexical/plugins/TextReplacementPlugin.test.tsx`,
 * case for case, against a real ProseMirror view, with the cases the donor
 * added for where a word starts and ends. Compiling and looking up rules is
 * proven in `lib/text-replacement/__tests__`.
 */

function rule(over: Partial<TextReplacementRule>): TextReplacementRule {
  return {
    id: "5f0c9a52-6f0e-4d0b-9f43-1d1d5a0d9f10",
    fromText: "teh",
    toText: "the",
    caseSensitive: false,
    enabled: true,
    sortOrder: 0,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    ...over,
  };
}

const TEH = compileRules([rule({})]);
const FN = compileRules([rule({ fromText: "fn", toText: "function" })]);
const bold = S.marks["bold"].create();
const code = S.marks["code"].create();
const link = S.marks["link"].create({ url: "https://example.com/" });

const paragraph = (...children: PMNode[]) =>
  S.node("paragraph", null, children);
const lineBreak = () => S.node("line_break");
const chip = () =>
  S.node("doc_ref", { uri: "qtap://notes/plan.md", displayName: "plan" });

interface Editor {
  view: EditorView;
  plugin: Plugin;
}

let editors: Editor[] = [];

/** An editor over one block, the caret at the block's end. */
function open(
  block: PMNode | string,
  rules: () => CompiledRules | null,
): Editor {
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const plugin = textReplacementPlugin(rules);
  const doc = S.node("doc", null, [
    typeof block === "string" ? paragraph(S.text(block)) : block,
  ]);
  const view = new EditorView(mount, {
    state: EditorState.create({ doc, plugins: [plugin, history()] }),
  });
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(view.state.doc, view.state.doc.resolve(1).end()),
    ),
  );
  const editor = { view, plugin };
  editors.push(editor);
  return editor;
}

/** Press a key, at `offset` within the block when given. Answers whether the plugin took it. */
function press(editor: Editor, key: string, offset?: number): boolean {
  const { view } = editor;
  if (offset !== undefined)
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, 1 + offset),
      ),
    );
  const event = new KeyboardEvent("keydown", { key });
  return (
    editor.plugin.props.handleKeyDown?.call(editor.plugin, view, event) === true
  );
}

/** The block's text, a line break as `\n` and a chip as `#`. */
const text = (editor: Editor) =>
  editor.view.state.doc.textBetween(
    0,
    editor.view.state.doc.content.size,
    undefined,
    (leaf) => (leaf.type.name === "line_break" ? "\n" : "#"),
  );

describe("textReplacementPlugin", () => {
  afterEach(() => {
    for (const editor of editors) {
      editor.view.destroy();
    }
    editors = [];
    document.body.replaceChildren();
  });

  describe("the feature itself", () => {
    it("replaces a trigger word on a boundary character", () => {
      const editor = open("const fn", () => FN);
      expect(press(editor, " ")).toBe(true);
      expect(text(editor)).toBe("const function ");
      expect(editor.view.state.selection.$from.parentOffset).toBe(
        "const function ".length,
      );
    });

    for (const boundary of [
      " ",
      "\u00A0",
      ".",
      ",",
      ";",
      ":",
      "!",
      "?",
      ")",
      "\t",
    ]) {
      it(`fires on the ${JSON.stringify(boundary)} boundary character`, () => {
        const editor = open("fn", () => FN);
        press(editor, boundary);
        expect(text(editor)).toBe(`function${boundary}`);
      });
    }

    it("leaves a non-boundary keystroke alone", () => {
      const editor = open("fn", () => FN);
      expect(press(editor, "a")).toBe(false);
      expect(text(editor)).toBe("fn");
    });

    it("never takes Return for a trigger", () => {
      const editor = open("fn", () => FN);
      expect(press(editor, "Enter")).toBe(false);
      expect(press(editor, "\n")).toBe(false);
      expect(text(editor)).toBe("fn");
    });

    it("reverts to the literal typed text in ONE undo", () => {
      const editor = open("const", () => FN);
      // A run of ordinary typing, then the trigger.
      for (const ch of " fn") {
        editor.view.dispatch(
          editor.view.state.tr.insertText(ch, editor.view.state.selection.from),
        );
      }
      press(editor, " ");
      expect(text(editor)).toBe("const function ");

      undo(editor.view.state, editor.view.dispatch);

      expect(text(editor)).toBe("const fn");
    });

    it("looks a word up without regard to case unless the rule asks for it", () => {
      const editor = open("TEH", () => TEH);
      press(editor, " ");
      expect(text(editor)).toBe("the ");

      const strict = compileRules([
        rule({ fromText: "API", toText: "interface", caseSensitive: true }),
      ]);
      const miss = open("api", () => strict);
      expect(press(miss, " ")).toBe(false);
    });

    it("reads the rules on each key, so a change needs no rebuild", () => {
      let rules: CompiledRules | null = null;
      const editor = open("teh", () => rules);
      expect(press(editor, " ")).toBe(false);
      rules = TEH;
      expect(press(editor, " ")).toBe(true);
      expect(text(editor)).toBe("the ");
    });
  });

  describe("bug 63: code is never rewritten", () => {
    it("does not fire inside a fenced code block", () => {
      const editor = open(
        S.node("code_block", null, [S.text("const fn")]),
        () => FN,
      );
      expect(press(editor, " ")).toBe(false);
      expect(text(editor)).toBe("const fn");
    });

    it("does not fire inside an inline code run", () => {
      const editor = open(paragraph(S.text("fn", [code])), () => FN);
      expect(press(editor, " ")).toBe(false);
      expect(text(editor)).toBe("fn");
    });

    it("STILL fires in ordinary prose (the regression check)", () => {
      const editor = open("fn", () => FN);
      press(editor, " ");
      expect(text(editor)).toBe("function ");
    });
  });

  describe("bail conditions", () => {
    it("does nothing while an IME composition is active", () => {
      const editor = open("fn", () => FN);
      Object.defineProperty(editor.view, "composing", {
        value: true,
        configurable: true,
      });
      expect(press(editor, " ")).toBe(false);
      expect(text(editor)).toBe("fn");
    });

    it("does nothing when the rule list is empty, or the host gives null", () => {
      expect(
        press(
          open("fn", () => compileRules([])),
          " ",
        ),
      ).toBe(false);
      expect(
        press(
          open("fn", () => null),
          " ",
        ),
      ).toBe(false);
    });

    it("does nothing when the cursor is mid-word rather than at the end", () => {
      const editor = open("fnx", () => FN);
      expect(press(editor, " ", 2)).toBe(false);
      expect(text(editor)).toBe("fnx");
    });

    it("does nothing mid-line before a space or punctuation: the caret is not at the end of its text", () => {
      const spaced = open("teh world", () => TEH);
      expect(press(spaced, " ", 3)).toBe(false);
      expect(text(spaced)).toBe("teh world");
      const stopped = open("teh.", () => TEH);
      expect(press(stopped, ".", 3)).toBe(false);
    });

    it("does nothing when the caret sits on a boundary (an empty word)", () => {
      expect(
        press(
          open("teh ", () => TEH),
          " ",
        ),
      ).toBe(false);
    });

    it("does nothing when the word does not match a rule", () => {
      const editor = open("notarule", () => FN);
      expect(press(editor, " ")).toBe(false);
      expect(text(editor)).toBe("notarule");
    });

    it("does nothing on a selection that is not a caret", () => {
      const editor = open("fn", () => FN);
      const { view } = editor;
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 3)),
      );
      expect(press(editor, " ")).toBe(false);
    });
  });

  describe("where a word starts and ends", () => {
    it("fires after other prose on the line", () => {
      const editor = open("type teh", () => TEH);
      expect(press(editor, " ")).toBe(true);
      expect(text(editor)).toBe("type the ");
    });

    it("fires after a line break, which starts a new word", () => {
      const editor = open(
        paragraph(S.text("first line"), lineBreak(), S.text("teh")),
        () => TEH,
      );
      expect(press(editor, " ")).toBe(true);
      expect(text(editor)).toBe("first line\nthe ");
    });

    it("fires before a line break: the caret is at the end of its text", () => {
      const editor = open(
        paragraph(S.text("teh"), lineBreak(), S.text("more")),
        () => TEH,
      );
      expect(press(editor, " ", 3)).toBe(true);
      expect(text(editor)).toBe("the \nmore");
    });

    it("fires after and before a chip, which is no part of a word", () => {
      const after = open(paragraph(chip(), S.text("teh")), () => TEH);
      expect(press(after, " ")).toBe(true);
      expect(text(after)).toBe("#the ");
      const before = open(paragraph(S.text("teh"), chip()), () => TEH);
      expect(press(before, " ", 3)).toBe(true);
      expect(text(before)).toBe("the #");
    });

    it("reads the word within one run of formatting", () => {
      // `te` in bold and `h` plain are two runs: the word before the caret is `h`.
      const split = open(
        paragraph(S.text("te", [bold]), S.text("h")),
        () => TEH,
      );
      expect(press(split, " ")).toBe(false);
      // A whole word in bold, the caret at the end of the bold run.
      const whole = open(
        paragraph(S.text("teh", [bold]), S.text(" and on")),
        () => TEH,
      );
      expect(press(whole, " ", 3)).toBe(true);
      expect(text(whole)).toBe("the  and on");
    });

    it("writes the replacement in the formatting of the word it replaces", () => {
      const editor = open(
        paragraph(S.text("say "), S.text("teh", [bold])),
        () => TEH,
      );
      press(editor, " ");
      const last = editor.view.state.doc.firstChild?.lastChild;
      expect(last?.text).toBe("the ");
      expect(last?.marks).toEqual([bold]);

      const linked = open(
        paragraph(S.text("teh", [link]), S.text(" after")),
        () => TEH,
      );
      press(linked, " ", 3);
      const first = linked.view.state.doc.firstChild?.firstChild;
      expect(first?.text).toBe("the ");
      expect(first?.marks).toEqual([link]);
    });
  });
});
