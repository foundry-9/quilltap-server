import {
  ChangeDetectionStrategy,
  Component,
  signal,
  viewChild,
} from "@angular/core";
import type { ComponentFixture } from "@angular/core/testing";
import { Plugin } from "prosemirror-state";
import { TextSelection } from "prosemirror-state";

import type { TouchReturn } from "@/lib/keyboard/touch-return";

import { clearBody, mount, settle } from "../testing/dom";
import { setHeading } from "./commands";
import {
  RichEditor,
  type EditorEnterMode,
  type EditorSubmit,
} from "./rich-editor";
import "./spec-harness";

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RichEditor],
  template: `
    <qt-rich-editor
      surfaceClass="qt-chat-composer-input"
      ariaLabel="Message"
      [value]="value()"
      [placeholder]="placeholder()"
      [disabled]="disabled()"
      [spellcheck]="spellcheck()"
      [enterMode]="enterMode()"
      [touchReturn]="touchReturn()"
      [plugins]="plugins()"
      (changed)="changes.push($event)"
      (submitted)="sends.push($event)"
      (imagePaste)="images.push($event)"
    />
  `,
})
class Host {
  readonly editor = viewChild.required(RichEditor);
  readonly value = signal("");
  readonly placeholder = signal("Say something");
  readonly disabled = signal(false);
  readonly spellcheck = signal(true);
  readonly enterMode = signal<EditorEnterMode>("chat");
  readonly touchReturn = signal<TouchReturn>("newline");
  readonly plugins = signal<readonly Plugin[]>([]);
  readonly changes: boolean[] = [];
  readonly sends: EditorSubmit[] = [];
  readonly images: File[] = [];
}

async function start(
  value = "",
): Promise<{
  fixture: ComponentFixture<Host>;
  host: Host;
  editor: RichEditor;
  editable: HTMLElement;
}> {
  const { fixture, element } = mount(Host);
  fixture.componentInstance.value.set(value);
  await settle(fixture);
  const host = fixture.componentInstance;
  return {
    fixture,
    host,
    editor: host.editor(),
    editable: element.querySelector("[contenteditable]") as HTMLElement,
  };
}

function key(
  editable: HTMLElement,
  name: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  editable.dispatchEvent(event);
  return event;
}

function typeText(editor: RichEditor, text: string): void {
  const view = editor.view()!;
  view.dispatch(view.state.tr.insertText(text));
}

function caretToEnd(editor: RichEditor): void {
  const view = editor.view()!;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)),
  );
}

describe("RichEditor", () => {
  afterEach(() => clearBody());

  describe("Markdown in and out", () => {
    it("shows the value and gives it back unchanged", async () => {
      const markdown =
        "# Ledger\n\n* first\n* second\n\nA line with **bold** and _slant_.";
      const { editor, editable } = await start(markdown);
      expect(editable.querySelector("h1.qt-lexical-h1")?.textContent).toBe(
        "Ledger",
      );
      expect(editable.querySelectorAll("li.qt-lexical-li")).toHaveLength(2);
      expect(
        editable.querySelector("strong.qt-lexical-bold")?.textContent,
      ).toBe("bold");
      expect(editor.getMarkdown()).toBe(markdown);
    });

    it("replaces the document when the value changes from outside", async () => {
      const { fixture, host, editor } = await start("one");
      host.value.set("two");
      await settle(fixture);
      expect(editor.getMarkdown()).toBe("two");
    });

    it("keeps what was typed when the same value is given again", async () => {
      const { fixture, host, editor } = await start("one");
      caretToEnd(editor);
      typeText(editor, " more");
      host.placeholder.set("Another hint");
      host.value.set("one");
      await settle(fixture);
      expect(editor.getMarkdown()).toBe("one more");
    });

    it("setMarkdown replaces the document", async () => {
      const { editor } = await start("one");
      editor.setMarkdown("- a\n- b");
      expect(editor.getMarkdown()).toBe("- a\n- b");
    });

    it("reports each edit, with whether any text is left", async () => {
      const { host, editor } = await start("");
      typeText(editor, "x");
      typeText(editor, " ");
      editor.setMarkdown("");
      typeText(editor, "   ");
      expect(host.changes).toEqual([true, true, false]);
    });

    it("prependText puts a paragraph and an empty one on top", async () => {
      const { editor } = await start("draft");
      editor.prependText("Notice");
      expect(editor.getMarkdown()).toBe("Notice\n\ndraft");
    });

    it("runs a command and says whether it applied", async () => {
      const { editor } = await start("Title");
      expect(editor.runCommand(setHeading("h2"))).toBe(true);
      expect(editor.getMarkdown()).toBe("## Title");
    });
  });

  describe("the editable area", () => {
    it("carries React's classes and names", async () => {
      const { editable } = await start("");
      expect(editable.classList.contains("qt-chat-composer-input")).toBe(true);
      expect(editable.classList.contains("qt-lexical-contenteditable")).toBe(
        true,
      );
      expect(editable.getAttribute("aria-label")).toBe("Message");
      expect(editable.getAttribute("aria-multiline")).toBe("true");
      expect(editable.getAttribute("aria-placeholder")).toBe("Say something");
      expect(editable.getAttribute("spellcheck")).toBe("true");
    });

    it("turns spell check off when told", async () => {
      const { fixture, host, editable } = await start("");
      host.spellcheck.set(false);
      await settle(fixture);
      expect(editable.getAttribute("spellcheck")).toBe("false");
    });

    it("cannot be edited while disabled", async () => {
      const { fixture, host, editable } = await start("");
      expect(editable.getAttribute("contenteditable")).toBe("true");
      host.disabled.set(true);
      await settle(fixture);
      expect(editable.getAttribute("contenteditable")).toBe("false");
    });

    it("draws the placeholder over an empty editor only", async () => {
      const { fixture, editor } = await start("");
      const hint = () =>
        (fixture.nativeElement as HTMLElement).querySelector(
          ".qt-lexical-placeholder",
        );
      expect(hint()?.textContent).toBe("Say something");
      expect(hint()?.getAttribute("aria-hidden")).toBe("true");
      typeText(editor, "x");
      await settle(fixture);
      expect(hint()).toBeNull();
    });
  });

  describe("Enter in the composer", () => {
    it("sends in chat mode, and Shift+Enter does not", async () => {
      const { host, editor, editable } = await start("hello");
      const sent = key(editable, "Enter");
      expect(sent.defaultPrevented).toBe(true);
      expect(host.sends).toEqual([{}]);
      caretToEnd(editor);
      key(editable, "Enter", { shiftKey: true });
      expect(host.sends).toHaveLength(1);
      expect(editor.getMarkdown()).toBe("hello\n");
    });

    it("in composition mode starts a paragraph, and Ctrl+Enter sends", async () => {
      const { fixture, host, editor, editable } = await start("hello");
      host.enterMode.set("composition");
      await settle(fixture);
      caretToEnd(editor);
      key(editable, "Enter");
      expect(host.sends).toEqual([]);
      expect(editor.getMarkdown()).toBe("hello\n");
      key(editable, "Enter", { ctrlKey: true });
      expect(host.sends).toEqual([{}]);
    });

    it("Ctrl+Shift+Enter sends as established fact in either mode", async () => {
      const { fixture, host, editable } = await start("hello");
      key(editable, "Enter", { ctrlKey: true, shiftKey: true });
      host.enterMode.set("composition");
      await settle(fixture);
      key(editable, "Enter", { ctrlKey: true, shiftKey: true });
      expect(host.sends).toEqual([
        { establishedFact: true },
        { establishedFact: true },
      ]);
    });

    it("leaves a code block from its blank last line before it would send", async () => {
      const { host, editor, editable } = await start("```\none\n```");
      caretToEnd(editor);
      key(editable, "Enter", { shiftKey: true });
      key(editable, "Enter");
      expect(host.sends).toEqual([]);
      typeText(editor, "after");
      expect(editor.getMarkdown()).toBe("```\none\n```\nafter");
    });

    it("on a touch keyboard set to add a line, Enter does not send", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === "(pointer: coarse)",
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }));
      const { fixture, host, editable } = await start("hello");
      key(editable, "Enter");
      expect(host.sends).toEqual([]);
      key(editable, "Enter", { ctrlKey: true });
      expect(host.sends).toEqual([{}]);
      host.touchReturn.set("send");
      await settle(fixture);
      key(editable, "Enter");
      expect(host.sends).toHaveLength(2);
      vi.unstubAllGlobals();
    });

    it("sends nothing in a document", async () => {
      const { fixture, host, editable } = await start("hello");
      host.enterMode.set("document");
      await settle(fixture);
      key(editable, "Enter");
      key(editable, "Enter", { ctrlKey: true });
      expect(host.sends).toEqual([]);
    });
  });

  it("gives a host plugin each key before the editor sends", async () => {
    const { fixture, host, editable } = await start("hello");
    const seen: string[] = [];
    host.plugins.set([
      new Plugin({
        props: {
          handleKeyDown: (_view, event) => {
            seen.push(event.key);
            return true;
          },
        },
      }),
    ]);
    await settle(fixture);
    key(editable, "Enter");
    expect(seen).toEqual(["Enter"]);
    expect(host.sends).toEqual([]);
  });

  it("keeps the document when the host's plugins change", async () => {
    const { fixture, host, editor } = await start("one");
    caretToEnd(editor);
    typeText(editor, " more");
    host.plugins.set([new Plugin({})]);
    await settle(fixture);
    expect(editor.getMarkdown()).toBe("one more");
  });

  it("hands a pasted image to the host, named for the moment", async () => {
    const { host, editable } = await start("");
    const file = new File(["x"], "shot.png", { type: "image/png" });
    const event = new Event("paste", {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: [{ type: "image/png", getAsFile: () => file }],
        getData: () => "",
        types: [],
      },
    });
    editable.dispatchEvent(event);
    expect(host.images).toHaveLength(1);
    expect(host.images[0].name).toMatch(/^pasted-image-\d+\.png$/);
    expect(host.images[0].type).toBe("image/png");
  });

  it("reports whether the caret is in a code block or a list", async () => {
    const { editor } = await start("```\ncode\n```\n- item");
    const view = editor.view()!;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)),
    );
    expect(editor.inCodeBlock()).toBe(true);
    expect(editor.inListItem()).toBe(false);
    caretToEnd(editor);
    expect(editor.inCodeBlock()).toBe(false);
    expect(editor.inListItem()).toBe(true);
  });
});
