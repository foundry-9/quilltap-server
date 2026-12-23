import type { Node as PMNode } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

import {
  installFakeHighlights,
  type FakeHighlights,
} from "../testing/css-highlights";
import { editorSchema as S } from "./schema";
import {
  TEMPLATE_TOKEN_REFRESH,
  templateTokenKey,
  templateTokenPlugin,
  type TemplateTokenNames,
} from "./template-token-plugin";

/**
 * Template-token highlighting against a real ProseMirror view. jsdom has no
 * CSS Custom Highlight API, so a stand-in records what is painted under the
 * two names the stylesheet has `::highlight()` rules for.
 */

const CHAR = "qt-template-char";
const USER = "qt-template-user";
const bold = S.marks["bold"].create();

const paragraph = (...children: PMNode[]) =>
  S.node("paragraph", null, children);

describe("templateTokenPlugin", () => {
  let highlights: FakeHighlights;
  let views: EditorView[] = [];

  beforeEach(() => {
    highlights = installFakeHighlights();
  });

  afterEach(() => {
    for (const view of views) {
      view.destroy();
    }
    views = [];
    document.body.replaceChildren();
    highlights.remove();
  });

  function open(
    names: () => TemplateTokenNames | null,
    ...blocks: PMNode[]
  ): EditorView {
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const view = new EditorView(mount, {
      state: EditorState.create({
        doc: S.node("doc", null, blocks),
        plugins: [templateTokenPlugin(names)],
      }),
    });
    views.push(view);
    return view;
  }

  it("tints the two tokens, whatever their case, with no names given", () => {
    open(
      () => ({}),
      paragraph(
        S.text(
          "{{char}} greets {{USER}} and {{char}} bows. {{other}} is left.",
        ),
      ),
    );
    expect(highlights.text(CHAR)).toEqual(["{{char}}", "{{char}}"]);
    expect(highlights.text(USER)).toEqual(["{{USER}}"]);
  });

  it("tints the character’s and the partner’s names as the tokens they could become", () => {
    open(
      () => ({ characterName: " Marisol ", userName: "Teodor" }),
      paragraph(
        S.text("Marisol waves at teodor. {{user}} waves back at MARISOL."),
      ),
    );
    expect(highlights.text(CHAR)).toEqual(["Marisol", "MARISOL"]);
    expect(highlights.text(USER)).toEqual(["teodor", "{{user}}"]);
  });

  it("takes a name for what it is, not for a pattern", () => {
    open(
      () => ({ characterName: "Dr. Q (ret.)" }),
      paragraph(S.text("Dr. Q (ret.) and Dr! Q (ret.)")),
    );
    expect(highlights.text(CHAR)).toEqual(["Dr. Q (ret.)"]);
  });

  it("gives a name both share to the character", () => {
    open(
      () => ({ characterName: "Marisol", userName: "marisol" }),
      paragraph(S.text("Marisol")),
    );
    expect(highlights.text(CHAR)).toEqual(["Marisol"]);
    expect(highlights.text(USER)).toEqual([]);
  });

  it("finds tokens in every block, and never across a change of formatting", () => {
    open(
      () => ({}),
      S.node("heading", { tag: "h2" }, [S.text("About {{char}}")]),
      S.node("list", null, [
        S.node("list_item", null, [S.text("{{user}} first")]),
      ]),
      paragraph(S.text("{{ch", [bold]), S.text("ar}}")),
    );
    expect(highlights.text(CHAR)).toEqual(["{{char}}"]);
    expect(highlights.text(USER)).toEqual(["{{user}}"]);
  });

  it("never changes the text, and adds nothing to the page", () => {
    const view = open(() => ({}), paragraph(S.text("{{char}} waits.")));
    expect(view.dom.querySelector("p")?.children).toHaveLength(0);
    expect(view.state.doc.textContent).toBe("{{char}} waits.");
  });

  it("follows the text as it is edited", () => {
    const view = open(() => ({}), paragraph(S.text("Nothing yet.")));
    expect(highlights.registry.has(CHAR)).toBe(false);
    view.dispatch(
      view.state.tr.insertText(" {{char}}", view.state.doc.content.size - 1),
    );
    expect(highlights.text(CHAR)).toEqual(["{{char}}"]);
    view.dispatch(view.state.tr.delete(1, view.state.doc.content.size - 1));
    expect(highlights.registry.has(CHAR)).toBe(false);
  });

  it("reads the names each time it paints, so a change needs only a transaction", () => {
    let names: TemplateTokenNames | null = {};
    const view = open(() => names, paragraph(S.text("Marisol and {{char}}")));
    expect(highlights.text(CHAR)).toEqual(["{{char}}"]);

    names = { characterName: "Marisol" };
    view.dispatch(
      view.state.tr.setMeta(templateTokenKey, TEMPLATE_TOKEN_REFRESH),
    );
    expect(highlights.text(CHAR)).toEqual(["Marisol", "{{char}}"]);

    names = null;
    view.dispatch(
      view.state.tr.setMeta(templateTokenKey, TEMPLATE_TOKEN_REFRESH),
    );
    expect(highlights.registry.has(CHAR)).toBe(false);
  });

  it("paints nothing when the host gives null", () => {
    open(() => null, paragraph(S.text("{{char}} and {{user}}")));
    expect(highlights.registry.size).toBe(0);
  });

  it("shares each highlight between editors, and takes its own ranges away when it goes", () => {
    const first = open(() => ({}), paragraph(S.text("{{char}} one")));
    const second = open(
      () => ({}),
      paragraph(S.text("{{char}} two, {{user}}")),
    );
    expect(highlights.text(CHAR)).toHaveLength(2);
    second.destroy();
    views = [first];
    expect(highlights.text(CHAR)).toHaveLength(1);
    expect(highlights.registry.has(USER)).toBe(false);
    first.destroy();
    views = [];
    expect(highlights.registry.has(CHAR)).toBe(false);
  });

  it("does nothing where the browser has no Custom Highlight API", () => {
    highlights.remove();
    const view = open(() => ({}), paragraph(S.text("{{char}}")));
    view.dispatch(view.state.tr.insertText("x", 1));
    expect(view.state.doc.textContent).toBe("x{{char}}");
    highlights = installFakeHighlights();
    expect(highlights.registry.size).toBe(0);
  });
});
