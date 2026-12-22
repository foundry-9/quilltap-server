/**
 * For the typeaheads' specs: a real ProseMirror editor over the editor's own
 * schema, in the document, with the plugins under test and the injector their
 * menus are drawn in.
 *
 * Text is seeded literally, never parsed as Markdown: half the cases are about
 * backslashes and colons, and a parse would eat them before a plugin saw them.
 */

import { ApplicationRef, EnvironmentInjector, provideZonelessChangeDetection, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { history, undo } from 'prosemirror-history';
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { EditorState, TextSelection, type Plugin } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';

import { windowContainer } from '../../ui/dialog-layer';
import { editorSchema } from '../schema';
import { blockLinesText } from './caret-context';

// jsdom has no layout for a Range, which ProseMirror asks for when it places
// the menu and when a transaction scrolls the caret into view. A real browser
// always answers.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function (): DOMRectList {
    return { length: 0, item: () => null, [Symbol.iterator]: () => [][Symbol.iterator]() } as unknown as DOMRectList;
  };
  Range.prototype.getBoundingClientRect = function (): DOMRect {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => '' } as DOMRect;
  };
}

const N = editorSchema.nodes;

export interface TypeaheadHarness {
  view: EditorView;
  injector: EnvironmentInjector;
  /** One paragraph of literal text, the caret at its end. */
  seed(text: string): void;
  /** One paragraph whose lines are joined by line breaks (Shift+Enter), the caret at its end. */
  seedLines(...lines: string[]): void;
  /** A paragraph whose `text` follows a bold run. */
  seedAfterBoldRun(bold: string, text: string): void;
  /** A paragraph whose `text` follows a document chip. */
  seedAfterChip(text: string): void;
  /** A fenced code block. */
  seedCodeBlock(text: string): void;
  /** A paragraph of inline code. */
  seedInlineCode(text: string): void;
  /** Any one block, the caret at its end. */
  seedBlock(block: PMNode): void;
  /** Type `text` a character at a time at the caret, as the keyboard would. */
  type(text: string): void;
  /** Press a key. `handled` is whether the editor's plugins took it. */
  press(key: string, init?: KeyboardEventInit): { handled: boolean; event: KeyboardEvent };
  /** Put the view into (or out of) an IME composition. */
  setComposing(composing: boolean): void;
  /** The document as text; a line break reads as a newline, blocks are parted by one. */
  text(): string;
  /** The caret's offset in its block. */
  caretOffset(): number;
  /** The open menu's element, or null when it is shut. */
  menu(): HTMLElement | null;
  /** The open menu's row labels, or null when it is shut. */
  menuRows(): string[] | null;
  /** The label of the highlighted row, or null. */
  activeRow(): string | null;
  undo(): void;
  /** Let effects, promises and the render they schedule settle. */
  settle(): Promise<void>;
  destroy(): void;
}

/**
 * Mount an editor. `plugins` is given the injector and returns the plugins
 * under test, in order; history comes after them. `providers` are the test
 * bed's, or `'configured'` when the spec has set it up itself.
 */
export function mountTypeaheadEditor(
  plugins: (injector: EnvironmentInjector) => Plugin[],
  providers: Provider[] | 'configured' = [],
): TypeaheadHarness {
  // A spec that has mounted a component of its own has configured the test bed already.
  if (providers !== 'configured') {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection(), ...providers] });
  }
  const injector = TestBed.inject(EnvironmentInjector);

  const place = document.createElement('div');
  // In the page, as an editor is: the menu's placement and focus need a connected editable.
  windowContainer()?.appendChild(place);
  const view = new EditorView(place, {
    state: EditorState.create({ schema: editorSchema, plugins: [...plugins(injector), history()] }),
  });

  const paragraph = (content: PMNode[]) => N['paragraph'].create(null, content);
  const text = (value: string, marks: readonly Mark[] = []) => (value ? [editorSchema.text(value, marks)] : []);

  /** Replace the document with one block and put the caret at its end; never an undo step. */
  const install = (block: PMNode) => {
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, block);
    tr.setSelection(TextSelection.create(tr.doc, tr.doc.content.size - 1));
    view.dispatch(tr.setMeta('addToHistory', false));
  };

  return {
    view,
    injector,
    seed: (value) => install(paragraph(text(value))),
    seedLines(...lines) {
      const content: PMNode[] = [];
      lines.forEach((line, index) => {
        if (index > 0) content.push(N['line_break'].create());
        content.push(...text(line));
      });
      install(paragraph(content));
    },
    seedAfterBoldRun: (bold, value) =>
      install(paragraph([...text(bold, [editorSchema.marks['bold'].create()]), ...text(value)])),
    seedAfterChip: (value) =>
      install(
        paragraph([
          N['doc_ref'].create({ uri: 'qtap://store/notes.md', displayName: 'notes.md', mountPointId: 'store', path: 'notes.md' }),
          ...text(value),
        ]),
      ),
    seedCodeBlock: (value) => install(N['code_block'].create(null, text(value))),
    seedInlineCode: (value) => install(paragraph(text(value, [editorSchema.marks['code'].create()]))),
    seedBlock: install,
    type(value) {
      for (const char of value) {
        const { from, to } = view.state.selection;
        const handled = view.someProp('handleTextInput', (handle) =>
          handle(view, from, to, char, () => view.state.tr.insertText(char, from, to)),
        );
        if (!handled) view.dispatch(view.state.tr.insertText(char, from, to));
      }
    },
    press(key, init = {}) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
      const handled = view.someProp('handleKeyDown', (handle) => handle(view, event)) === true;
      return { handled, event };
    },
    setComposing(composing) {
      Object.defineProperty(view, 'composing', { value: composing, configurable: true });
    },
    text() {
      const blocks: string[] = [];
      view.state.doc.forEach((block) => blocks.push(block.isTextblock ? blockLinesText(block) : block.textContent));
      return blocks.join('\n');
    },
    caretOffset: () => view.state.selection.$from.parentOffset,
    menu: () => document.querySelector<HTMLElement>('.qt-typeahead-menu'),
    menuRows() {
      const menu = document.querySelector<HTMLElement>('.qt-typeahead-menu');
      if (!menu) return null;
      return Array.from(menu.querySelectorAll('.qt-typeahead-option-label')).map((row) => row.textContent ?? '');
    },
    activeRow: () =>
      document.querySelector('.qt-typeahead-menu .qt-typeahead-option-active .qt-typeahead-option-label')?.textContent ?? null,
    undo() {
      undo(view.state, view.dispatch);
    },
    async settle() {
      for (let turn = 0; turn < 3; turn += 1) {
        await Promise.resolve();
        await TestBed.inject(ApplicationRef).whenStable();
      }
    },
    destroy() {
      view.destroy();
      place.remove();
    },
  };
}
