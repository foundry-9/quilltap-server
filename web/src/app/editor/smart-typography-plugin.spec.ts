import { history, undo } from "prosemirror-history";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, TextSelection, type Plugin } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import {
  ELLIPSIS,
  EM_DASH,
  EN_DASH,
  type SmartTypographyOptions,
} from "@/lib/smart-typography/engine";
import { compileRules } from "@/lib/text-replacement/rules";

import { editorSchema as S } from "./schema";
import { smartTypographyPlugin } from "./smart-typography-plugin";
import { textReplacementPlugin } from "./text-replacement-plugin";

/**
 * Smart typography as typed: React's
 * `__tests__/unit/components/chat/lexical/plugins/SmartTypographyPlugin.test.tsx`,
 * case for case, against a real ProseMirror view. The engine is proven by its
 * own corpus in `lib/`; under test here is the plumbing: the bails, the caret,
 * the revert window, and the order against text replacement.
 *
 * A key is handed to the plugin's `handleKeyDown`. A key it declines would be
 * inserted by the browser, so these tests insert it themselves where a case
 * needs the text.
 */

const ON: SmartTypographyOptions = { dashes: true, ellipsis: true };
const bold = S.marks["bold"].create();
const code = S.marks["code"].create();

const paragraph = (...children: PMNode[]) =>
  S.node("paragraph", null, children);
const prose = (text: string) => paragraph(...(text ? [S.text(text)] : []));

interface Editor {
  view: EditorView;
  plugin: Plugin;
}

let editors: Editor[] = [];

/** An editor over one block, the caret at the block's end. */
function open(
  block: PMNode | string,
  options: () => SmartTypographyOptions | null = () => ON,
  more: Plugin[] = [],
): Editor {
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const plugin = smartTypographyPlugin(options);
  const doc = S.node("doc", null, [
    typeof block === "string" ? prose(block) : block,
  ]);
  const view = new EditorView(mount, {
    state: EditorState.create({ doc, plugins: [plugin, ...more, history()] }),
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

/** Press a key at the caret. Answers whether the plugin took it. */
function press(
  editor: Editor,
  key: string,
  modifiers: KeyboardEventInit = {},
): boolean {
  const event = new KeyboardEvent("keydown", { key, ...modifiers });
  return (
    editor.plugin.props.handleKeyDown?.call(
      editor.plugin,
      editor.view,
      event,
    ) === true
  );
}

/** What the browser does with a key the plugin declined. */
function typeLiterally(editor: Editor, text: string): void {
  editor.view.dispatch(
    editor.view.state.tr.insertText(text, editor.view.state.selection.from),
  );
}

const text = (editor: Editor) => editor.view.state.doc.textContent;
const caret = (editor: Editor) =>
  editor.view.state.selection.$from.parentOffset;

describe("smartTypographyPlugin", () => {
  afterEach(() => {
    for (const editor of editors) {
      editor.view.destroy();
    }
    editors = [];
    document.body.replaceChildren();
  });

  describe("the dash ladder", () => {
    it("turns a second hyphen into an en dash", () => {
      const editor = open("1920-");
      expect(press(editor, "-")).toBe(true);
      expect(text(editor)).toBe(`1920${EN_DASH}`);
    });

    it("promotes the en dash to an em dash on the third hyphen", () => {
      const editor = open(`wait${EN_DASH}`);
      press(editor, "-");
      expect(text(editor)).toBe(`wait${EM_DASH}`);
    });

    it("walks the whole ladder from a bare word", () => {
      const editor = open("wait");
      // The first hyphen is ordinary typing: the plugin must not swallow it.
      expect(press(editor, "-")).toBe(false);
      typeLiterally(editor, "-");

      expect(press(editor, "-")).toBe(true);
      expect(text(editor)).toBe(`wait${EN_DASH}`);

      expect(press(editor, "-")).toBe(true);
      expect(text(editor)).toBe(`wait${EM_DASH}`);
    });

    it("stops at the em dash: a fourth hyphen is the way out", () => {
      const editor = open(`wait${EM_DASH}`);
      expect(press(editor, "-")).toBe(false);
      expect(text(editor)).toBe(`wait${EM_DASH}`);
    });
  });

  describe("the ellipsis", () => {
    it("turns a third dot into an ellipsis", () => {
      const editor = open("Well..");
      expect(press(editor, ".")).toBe(true);
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);
    });

    it("leaves a second dot alone", () => {
      const editor = open("Well.");
      expect(press(editor, ".")).toBe(false);
      expect(text(editor)).toBe("Well.");
    });

    it("leaves a dot after an existing ellipsis alone", () => {
      const editor = open(`Well${ELLIPSIS}`);
      press(editor, ".");
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);
    });

    it("places the caret immediately after the substitution", () => {
      const editor = open("Well..");
      press(editor, ".");
      expect(caret(editor)).toBe(5);
    });
  });

  describe("where it writes", () => {
    it("keeps the formatting of the text it rewrites", () => {
      const editor = open(paragraph(S.text("plain "), S.text("wait-", [bold])));
      press(editor, "-");
      const last = editor.view.state.doc.firstChild?.lastChild;
      expect(last?.text).toBe(`wait${EN_DASH}`);
      expect(last?.marks).toEqual([bold]);
    });

    it("reads only the caret’s own run: a hyphen in other formatting is not the first of two", () => {
      const split = open(paragraph(S.text("wait-", [bold]), S.text("-x")));
      split.view.dispatch(
        split.view.state.tr.setSelection(
          TextSelection.create(split.view.state.doc, 7),
        ),
      );
      // Behind the caret, in its own run, is one hyphen: an en dash, not an em dash.
      expect(press(split, "-")).toBe(true);
      expect(text(split)).toBe(`wait-${EN_DASH}x`);
    });

    it("works in the middle of a line", () => {
      const editor = open("wait- for it");
      editor.view.dispatch(
        editor.view.state.tr.setSelection(
          TextSelection.create(editor.view.state.doc, 6),
        ),
      );
      expect(press(editor, "-")).toBe(true);
      expect(text(editor)).toBe(`wait${EN_DASH} for it`);
      expect(caret(editor)).toBe(5);
    });
  });

  describe("bail conditions", () => {
    it("ignores a non-trigger keystroke", () => {
      const editor = open("wait-");
      expect(press(editor, "x")).toBe(false);
      expect(text(editor)).toBe("wait-");
    });

    it("does not fire inside a fenced code block", () => {
      const editor = open(
        S.node("code_block", null, [S.text("npm run build -")]),
      );
      expect(press(editor, "-")).toBe(false);
      expect(text(editor)).toBe("npm run build -");
    });

    it("does not fire inside inline code", () => {
      const editor = open(paragraph(S.text("--verbose..", [code])));
      expect(press(editor, ".")).toBe(false);
      expect(text(editor)).toBe("--verbose..");
    });

    it("does not fire during IME composition", () => {
      const editor = open("wait-");
      Object.defineProperty(editor.view, "composing", {
        value: true,
        configurable: true,
      });
      expect(press(editor, "-")).toBe(false);
      expect(text(editor)).toBe("wait-");
    });

    it("does not fire at the start of a block", () => {
      const editor = open("");
      expect(press(editor, "-")).toBe(false);
      expect(text(editor)).toBe("");
    });

    it("does not fire on a modified trigger key (a shortcut, not typing)", () => {
      const editor = open("wait-");
      expect(press(editor, "-", { metaKey: true })).toBe(false);
      expect(press(editor, "-", { ctrlKey: true })).toBe(false);
      expect(press(editor, "-", { altKey: true })).toBe(false);
      expect(text(editor)).toBe("wait-");
    });

    it("does not fire on a selection that is not a caret", () => {
      const editor = open("wait-");
      const { view } = editor;
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(
            view.state.doc,
            1,
            view.state.doc.resolve(1).end(),
          ),
        ),
      );
      expect(press(editor, "-")).toBe(false);
      expect(text(editor)).toBe("wait-");
    });
  });

  describe("per-rule gating", () => {
    it("honors dashes off / ellipsis on", () => {
      const options = () => ({ dashes: false, ellipsis: true });
      expect(press(open("wait-", options), "-")).toBe(false);
      const dots = open("Well..", options);
      expect(press(dots, ".")).toBe(true);
      expect(text(dots)).toBe(`Well${ELLIPSIS}`);
    });

    it("honors ellipsis off / dashes on", () => {
      const options = () => ({ dashes: true, ellipsis: false });
      expect(press(open("Well..", options), ".")).toBe(false);
      const dash = open("wait-", options);
      expect(press(dash, "-")).toBe(true);
      expect(text(dash)).toBe(`wait${EN_DASH}`);
    });

    it("does nothing at all when both are off", () => {
      const options = () => ({ dashes: false, ellipsis: false });
      expect(press(open("wait-", options), "-")).toBe(false);
      expect(press(open("Well..", options), ".")).toBe(false);
    });

    it("is inert when the host gives null", () => {
      const editor = open("wait-", () => null);
      expect(press(editor, "-")).toBe(false);
      expect(text(editor)).toBe("wait-");
    });

    it("reads the options on each key, so a settings change needs no rebuild", () => {
      let options: SmartTypographyOptions | null = {
        dashes: false,
        ellipsis: true,
      };
      const editor = open("wait-", () => options);
      expect(press(editor, "-")).toBe(false);
      options = ON;
      expect(press(editor, "-")).toBe(true);
      expect(text(editor)).toBe(`wait${EN_DASH}`);
    });
  });

  describe("undo and escape", () => {
    it("reverts in ONE undo", () => {
      const editor = open("Well..");
      press(editor, ".");
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);

      undo(editor.view.state, editor.view.dispatch);

      // The text before the substitution: the third dot's key was taken, never
      // inserted, so an undo cannot bring it back. Backspace is what restores
      // the literal characters.
      expect(text(editor)).toBe("Well..");
    });

    it("is its own undo step: the typing before it survives the undo", () => {
      const editor = open("Well");
      typeLiterally(editor, ".");
      typeLiterally(editor, ".");
      press(editor, ".");
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);

      undo(editor.view.state, editor.view.dispatch);

      expect(text(editor)).toBe("Well..");
    });

    it("reverts on an immediate Backspace, restoring the literal characters", () => {
      const editor = open("Well..");
      press(editor, ".");
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);

      expect(press(editor, "Backspace")).toBe(true);
      expect(text(editor)).toBe("Well...");
      expect(caret(editor)).toBe(7);
    });

    it("restores the en dash literal, not a bare hyphen", () => {
      const editor = open("1920-");
      press(editor, "-");
      press(editor, "Backspace");
      expect(text(editor)).toBe("1920--");
    });

    it("restores what was typed before an em dash, keeping the en dash", () => {
      const editor = open(`wait${EN_DASH}`);
      press(editor, "-");
      expect(text(editor)).toBe(`wait${EM_DASH}`);

      press(editor, "Backspace");
      expect(text(editor)).toBe(`wait${EN_DASH}-`);
    });

    it("does not revert an en dash the writer typed themselves", () => {
      const editor = open(`1920${EN_DASH}`);
      expect(press(editor, "Backspace")).toBe(false);
      expect(text(editor)).toBe(`1920${EN_DASH}`);
    });

    it("never reverts on a modifier-Backspace (that deletes a word or line)", () => {
      const editor = open("Well..");
      press(editor, ".");
      expect(press(editor, "Backspace", { metaKey: true })).toBe(false);
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);
      // The window is closed, so a plain Backspace after it is ordinary.
      expect(press(editor, "Backspace")).toBe(false);
    });

    it("forgets the substitution once anything else happens", () => {
      const editor = open("Well..");
      press(editor, ".");
      press(editor, "x");
      typeLiterally(editor, "x");

      expect(press(editor, "Backspace")).toBe(false);
      expect(text(editor)).toBe(`Well${ELLIPSIS}x`);
    });

    it("ends the window on a keystroke that changes nothing at all", () => {
      const editor = open("Well..");
      press(editor, ".");
      // A bare modifier: the caret has not moved and the text is untouched, so
      // every check the revert makes for itself would still pass.
      press(editor, "Shift");

      expect(press(editor, "Backspace")).toBe(false);
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);
    });

    it("never revives a memo for a second Backspace", () => {
      const editor = open("Well..");
      press(editor, ".");
      press(editor, "Backspace");
      expect(text(editor)).toBe("Well...");

      expect(press(editor, "Backspace")).toBe(false);
      expect(text(editor)).toBe("Well...");
    });

    it("declines to revert once the caret has moved off the substitution", () => {
      const editor = open("Well..");
      press(editor, ".");
      const { view } = editor;
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)),
      );
      expect(press(editor, "Backspace")).toBe(false);
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);
    });

    it("ends the revert window on blur", () => {
      const editor = open("Well..");
      press(editor, ".");
      editor.plugin.props.handleDOMEvents?.blur?.call(
        editor.plugin,
        editor.view,
        new FocusEvent("blur"),
      );
      expect(press(editor, "Backspace")).toBe(false);
      expect(text(editor)).toBe(`Well${ELLIPSIS}`);
    });
  });

  /**
   * `.` is a word boundary for text replacement as well, so the order of the
   * two plugins is the whole specification: smart typography first.
   */
  describe("with text replacement below it", () => {
    const RULES = compileRules([
      {
        id: "5f0c9a52-6f0e-4d0b-9f43-1d1d5a0d9f10",
        fromText: "Aris",
        toText: "Aristarchus the Wise",
        caseSensitive: false,
        enabled: true,
        sortOrder: 0,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
      },
    ]);

    function pair(content: string) {
      const replacement = textReplacementPlugin(() => RULES);
      const editor = open(content, () => ON, [replacement]);
      // The key goes to typography first, then to replacement, then to the browser.
      const key = (k: string): void => {
        if (press(editor, k)) return;
        const event = new KeyboardEvent("keydown", { key: k });
        if (
          replacement.props.handleKeyDown?.call(
            replacement,
            editor.view,
            event,
          ) === true
        )
          return;
        typeLiterally(editor, k);
      };
      return { editor, key };
    }

    it("resolves `Aris...` as replacement, then no match, then ellipsis", () => {
      const { editor, key } = pair("Aris");
      key(".");
      expect(text(editor)).toBe("Aristarchus the Wise.");
      key(".");
      expect(text(editor)).toBe("Aristarchus the Wise..");
      key(".");
      expect(text(editor)).toBe(`Aristarchus the Wise${ELLIPSIS}`);
    });

    it("leaves a plain text replacement untouched", () => {
      const { editor, key } = pair("Aris");
      key(" ");
      expect(text(editor)).toBe("Aristarchus the Wise ");
    });
  });
});
