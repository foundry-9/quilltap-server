import type { Node as PMNode } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import { PUNCTUATION_RULE_MESSAGES } from "@/lib/punctuation-lint/engine";
import {
  NARRATION_HIGHLIGHT_NAME,
  NO_DIALOGUE_HIGHLIGHT_NAME,
  OOC_HIGHLIGHT_NAME,
  PUNCTUATION_HIGHLIGHT_NAME,
} from "@/lib/punctuation-lint/highlight-paint";

import {
  installFakeHighlights,
  type FakeHighlights,
} from "../testing/css-highlights";
import {
  PUNCTUATION_LINT_REFRESH,
  punctuationLintKey,
  punctuationLintPlugin,
  type PunctuationLintInputs,
} from "./punctuation-lint-plugin";
import { editorSchema as S } from "./schema";

/**
 * Punctuation warnings: React's
 * `__tests__/unit/components/chat/lexical/plugins/PunctuationLintPlugin.test.tsx`,
 * case for case, against a real ProseMirror view. The rules are pinned by the
 * engine's corpus in `lib/`, so this proves only what the adapter adds: that
 * the document becomes the right blocks, that the painted ranges land on the
 * right characters, that the text is never touched, and that the setting
 * turns it off.
 *
 * jsdom has no CSS Custom Highlight API, so a stand-in records what is
 * painted, as in React's suite.
 */

const ON: PunctuationLintInputs = { enabled: true, proseMode: false };
const PROSE: PunctuationLintInputs = { enabled: true, proseMode: true };
const bold = S.marks["bold"].create();
const code = S.marks["code"].create();

const paragraph = (...children: PMNode[]) =>
  S.node("paragraph", null, children);
const prose = (text: string) => paragraph(...(text ? [S.text(text)] : []));

interface Harness {
  view: EditorView;
  inputs: { current: PunctuationLintInputs | null };
}

describe("punctuationLintPlugin", () => {
  let highlights: FakeHighlights;
  let harnesses: Harness[] = [];

  beforeEach(() => {
    highlights = installFakeHighlights();
  });

  afterEach(() => {
    for (const harness of harnesses) {
      harness.view.destroy();
    }
    harnesses = [];
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
    highlights.remove();
  });

  function open(
    inputs: PunctuationLintInputs | null = ON,
    ...blocks: PMNode[]
  ): Harness {
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const box = { current: inputs };
    const doc = S.node("doc", null, blocks.length > 0 ? blocks : [paragraph()]);
    const view = new EditorView(mount, {
      state: EditorState.create({
        doc,
        plugins: [punctuationLintPlugin(() => box.current)],
      }),
    });
    const harness = { view, inputs: box };
    harnesses.push(harness);
    return harness;
  }

  /** Replace the document with one block, the caret at its end (React's `seedParagraph`). */
  function seed(harness: Harness, block: PMNode | string): void {
    const { view } = harness;
    const node = typeof block === "string" ? prose(block) : block;
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, node);
    view.dispatch(
      tr.setSelection(TextSelection.create(tr.doc, tr.doc.resolve(1).end())),
    );
  }

  const painted = (name: string = PUNCTUATION_HIGHLIGHT_NAME) =>
    highlights.text(name);

  it("paints a double quote opened inside open dialogue, and nothing else", () => {
    const harness = open();
    seed(harness, '"He told me "go away" and left."');
    expect(painted()).toEqual(['"', '"']);
    const ranges =
      highlights.registry.get(PUNCTUATION_HIGHLIGHT_NAME)?.ranges ?? [];
    expect(ranges.map((range) => range.startContainer.nodeType)).toEqual([
      Node.TEXT_NODE,
      Node.TEXT_NODE,
    ]);
    expect(ranges.map((range) => range.startOffset)).toEqual([12, 20]);
  });

  it("never changes the text, and adds nothing to the page", () => {
    const harness = open();
    const text = '"He told me "go away" and *left.';
    seed(harness, text);
    const before = harness.view.state.doc;
    expect(painted().length).toBeGreaterThan(0);
    expect(harness.view.state.doc.textContent).toBe(text);
    expect(harness.view.state.doc.eq(before)).toBe(true);
    expect(harness.view.dom.querySelector("p")?.children).toHaveLength(0);
  });

  it("clears the paint once the mistake is fixed", () => {
    const harness = open();
    seed(harness, '"He told me "go away" and left."');
    expect(painted()).toHaveLength(2);
    seed(harness, "\"He told me 'go away' and left.\"");
    expect(highlights.registry.has(PUNCTUATION_HIGHLIGHT_NAME)).toBe(false);
  });

  it("does not flag an opener the caret has just typed", () => {
    const harness = open();
    seed(harness, 'He said "');
    expect(painted()).toEqual([]);
  });

  it("maps offsets across text nodes and soft line breaks", () => {
    const harness = open(
      ON,
      paragraph(
        S.text('"Bold', [bold]),
        S.node("line_break"),
        S.text('then "nested" and done."'),
      ),
    );
    harness.view.dispatch(
      harness.view.state.tr.setSelection(
        TextSelection.create(harness.view.state.doc, 1),
      ),
    );
    const ranges =
      highlights.registry.get(PUNCTUATION_HIGHLIGHT_NAME)?.ranges ?? [];
    expect(
      ranges.map((range) => [
        range.startContainer.textContent,
        range.startOffset,
      ]),
    ).toEqual([
      ['then "nested" and done."', 5],
      ['then "nested" and done."', 12],
    ]);
  });

  it("lints each block of a list and of a table on its own", () => {
    const cell = (text: string) => S.node("table_cell", null, [prose(text)]);
    const harness = open(
      ON,
      S.node("list", null, [
        S.node("list_item", null, [S.text('"one "two" three"')]),
        S.node("list_nest", null, [
          S.node("list", null, [S.node("list_item", null, [S.text("plain")])]),
        ]),
      ]),
      S.node("table", null, [
        S.node("table_row", null, [cell('"four "five" six"'), cell("fine")]),
      ]),
      S.node("quote", null, [S.text('"seven "eight" nine"')]),
    );
    expect(painted()).toEqual(['"', '"', '"', '"', '"', '"']);
  });

  it("leaves code blocks and inline code alone", () => {
    const harness = open();
    seed(harness, S.node("code_block", null, [S.text('echo "a "b" c"')]));
    expect(painted()).toEqual([]);
    seed(harness, paragraph(S.text("run "), S.text('a "b" c', [code])));
    expect(painted()).toEqual([]);
  });

  it("counts a chip as one character that is no part of the text", () => {
    const chip = S.node("doc_ref", {
      uri: "qtap://notes/plan.md",
      displayName: "plan",
    });
    const harness = open(
      ON,
      paragraph(S.text('"See '), chip, S.text(' and "go away" now."')),
    );
    harness.view.dispatch(
      harness.view.state.tr.setSelection(
        TextSelection.create(harness.view.state.doc, 1),
      ),
    );
    expect(painted()).toEqual(['"', '"']);
    const ranges =
      highlights.registry.get(PUNCTUATION_HIGHLIGHT_NAME)?.ranges ?? [];
    expect(ranges.map((range) => range.startOffset)).toEqual([5, 13]);
  });

  it("paints nothing when the setting is off", () => {
    const harness = open({ enabled: false, proseMode: false });
    seed(harness, '"He told me "go away" and left."');
    expect(painted()).toEqual([]);
  });

  it("paints nothing when the host gives null", () => {
    const harness = open(null);
    seed(harness, '"He told me "go away" and left."');
    expect(painted()).toEqual([]);
    expect(punctuationLintKey.getState(harness.view.state)?.spans).toEqual([]);
  });

  it("repaints when the inputs change, on the refresh meta and with no edit", () => {
    const harness = open({ enabled: false, proseMode: false });
    seed(harness, '"He told me "go away" and left."');
    expect(painted()).toEqual([]);
    harness.inputs.current = ON;
    harness.view.dispatch(
      harness.view.state.tr.setMeta(
        punctuationLintKey,
        PUNCTUATION_LINT_REFRESH,
      ),
    );
    expect(painted()).toEqual(['"', '"']);
  });

  it("does nothing where the browser has no Custom Highlight API", () => {
    highlights.remove();
    const harness = open();
    seed(harness, '"He told me "go away" and left."');
    expect(punctuationLintKey.getState(harness.view.state)?.spans).toEqual([]);
    highlights = installFakeHighlights();
  });

  it("shares each highlight between editors, and takes its own ranges away when it goes", () => {
    const first = open();
    const second = open();
    seed(first, 'He said "one "two" three"');
    seed(second, 'She said "four "five" six"');
    expect(painted()).toHaveLength(4);
    second.view.destroy();
    harnesses = [first];
    expect(painted()).toHaveLength(2);
    first.view.destroy();
    harnesses = [];
    expect(highlights.registry.has(PUNCTUATION_HIGHLIGHT_NAME)).toBe(false);
  });

  describe("the hover explanation", () => {
    function hover(harness: Harness, node: Node, offset: number): void {
      const scope = document as unknown as { caretPositionFromPoint?: unknown };
      scope.caretPositionFromPoint = () => ({ offsetNode: node, offset });
      harness.view.dom.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true, clientX: 1, clientY: 1 }),
      );
      delete scope.caretPositionFromPoint;
    }

    it("is the editable root’s title while the pointer is over a painted mark, in React’s words", () => {
      const harness = open(PROSE);
      seed(harness, 'She waits." ((brb))');
      const text = harness.view.dom.querySelector("p")?.firstChild as Text;
      const root = harness.view.dom;

      hover(harness, text, text.data.indexOf('"'));
      // The specific mark wins over the no-dialogue tint it sits in.
      expect(root.getAttribute("title")).toBe(
        PUNCTUATION_RULE_MESSAGES["stray-closing-quote"],
      );

      hover(harness, text, 2);
      expect(root.getAttribute("title")).toBe(
        PUNCTUATION_RULE_MESSAGES["no-dialogue"],
      );

      // The preview is not a warning: it explains nothing.
      hover(harness, text, text.data.indexOf("brb"));
      expect(root.hasAttribute("title")).toBe(false);
    });

    it("is taken away with the editor", () => {
      const harness = open();
      seed(harness, '"He told me "go away" and left."');
      const text = harness.view.dom.querySelector("p")?.firstChild as Text;
      const root = harness.view.dom;
      hover(harness, text, 12);
      expect(root.hasAttribute("title")).toBe(true);
      harness.view.destroy();
      harnesses = [];
      expect(root.hasAttribute("title")).toBe(false);
    });
  });

  describe("prose mode", () => {
    it("paints nothing of the kind outside prose mode", () => {
      const harness = open();
      seed(harness, "She waits. ((brb))");
      expect(painted(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual([]);
      expect(painted(NARRATION_HIGHLIGHT_NAME)).toEqual([]);
      expect(painted(OOC_HIGHLIGHT_NAME)).toEqual([]);
    });

    it("previews narration and asides, and flags a draft with no dialogue", () => {
      const harness = open(PROSE);
      seed(harness, "You came, Theo said. ((brb))");
      expect(painted(NARRATION_HIGHLIGHT_NAME)).toEqual([
        "You came, Theo said.",
      ]);
      expect(painted(OOC_HIGHLIGHT_NAME)).toEqual(["((brb))"]);
      expect(painted(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual([
        "You came, Theo said.",
      ]);
    });

    it("drops the no-dialogue tint once a quote opens, keeping the preview", () => {
      const harness = open(PROSE);
      seed(harness, '"You came," Theo said.');
      expect(painted(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual([]);
      expect(painted(NARRATION_HIGHLIGHT_NAME)).toEqual(["Theo said."]);
    });

    it("keeps the preview but drops the tint when warnings are off", () => {
      const harness = open({ enabled: false, proseMode: true });
      seed(harness, "She waits.");
      expect(painted(NO_DIALOGUE_HIGHLIGHT_NAME)).toEqual([]);
      expect(painted(NARRATION_HIGHLIGHT_NAME)).toEqual(["She waits."]);
    });

    it("lifts the aside paint from selected text and restores it after", () => {
      const harness = open(PROSE);
      seed(harness, "You came, Theo said. ((brb))");
      const text = harness.view.dom.querySelector("p")?.firstChild as Text;
      const at = text.data.indexOf("((");
      const select = (start: number, end: number) => {
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, end);
        const selection = document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      };

      select(0, text.length);
      expect(painted(OOC_HIGHLIGHT_NAME)).toEqual([]);
      expect(painted(NARRATION_HIGHLIGHT_NAME)).toEqual([
        "You came, Theo said.",
      ]);

      select(at, at + 3);
      expect(painted(OOC_HIGHLIGHT_NAME)).toEqual(["rb))"]);

      select(at + 3, at + 4);
      expect(painted(OOC_HIGHLIGHT_NAME)).toEqual(["((b", "b))"]);

      select(at, at);
      expect(painted(OOC_HIGHLIGHT_NAME)).toEqual(["((brb))"]);
      expect(harness.view.state.doc.textContent).toBe(
        "You came, Theo said. ((brb))",
      );
    });

    it("ranks a specific warning above the tint above the preview", () => {
      const harness = open(PROSE);
      seed(harness, 'She waits." ((brb))');
      const priority = (name: string) =>
        highlights.registry.get(name)?.priority ?? -1;
      expect(priority(PUNCTUATION_HIGHLIGHT_NAME)).toBeGreaterThan(
        priority(NO_DIALOGUE_HIGHLIGHT_NAME),
      );
      expect(priority(NO_DIALOGUE_HIGHLIGHT_NAME)).toBeGreaterThan(
        priority(OOC_HIGHLIGHT_NAME),
      );
      expect(priority(OOC_HIGHLIGHT_NAME)).toBeGreaterThan(
        priority(NARRATION_HIGHLIGHT_NAME),
      );
    });
  });
});
