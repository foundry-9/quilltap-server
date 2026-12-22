import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cwd } from 'node:process';

import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { redo, undo } from 'prosemirror-history';
import type { EditorView } from 'prosemirror-view';

import { clearBody, mount as mountHost } from '../../testing/dom';
import { applyTextEdits, codeText, insertTextAt, selectOffsets, selectionOffsets } from './code-document';
import { CodeEditor, type CodeEditorLanguage, type CodeEditorMarker } from './code-editor';

/**
 * The code editor against a real ProseMirror view: the cases of React's
 * `__tests__/unit/components/code-editor/CodeEditor.test.tsx`, held to the
 * same answers. Fidelity (every bundled theme file, tabs, CRLF, no final
 * newline and an empty file come back byte for byte, and mounting alone emits
 * nothing), the external-value rule, the keyboard, the handle and the markup.
 */

let seed: ((host: Host) => void) | null = null;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CodeEditor],
  template: `
    @if (shown()) {
      <qt-code-editor
        [value]="value()"
        [language]="language()"
        [readOnly]="readOnly()"
        [markers]="markers()"
        [debounceMs]="debounceMs()"
        [ariaLabel]="ariaLabel()"
        [ariaLabelledBy]="ariaLabelledBy()"
        [height]="height()"
        class="mt-2"
        (changed)="record($event)"
      />
    }
  `,
})
class Host {
  readonly shown = signal(true);
  readonly value = signal('');
  readonly language = signal<CodeEditorLanguage>('css');
  readonly readOnly = signal(false);
  readonly markers = signal<readonly CodeEditorMarker[]>([]);
  readonly debounceMs = signal(50);
  readonly ariaLabel = signal<string | undefined>('Source');
  readonly ariaLabelledBy = signal<string | undefined>(undefined);
  readonly height = signal<string | undefined>(undefined);
  readonly editor = viewChild(CodeEditor);
  readonly changes: string[] = [];

  constructor() {
    seed?.(this);
  }

  record(value: string): void {
    this.changes.push(value);
  }
}

interface Mounted {
  fixture: ComponentFixture<Host>;
  host: Host;
  element: HTMLElement;
  handle: CodeEditor;
  view: EditorView;
  changes: string[];
  rerender: (value: string) => void;
  unmount: () => void;
}

function mount(value: string, language: CodeEditorLanguage = 'css', extra: (host: Host) => void = () => {}): Mounted {
  // The inputs are set before the first render, as React's props are.
  seed = (host) => {
    host.value.set(value);
    host.language.set(language);
    extra(host);
  };
  const { fixture, element } = mountHost(Host);
  seed = null;
  const host = fixture.componentInstance;
  const handle = host.editor();
  const view = handle?.editorView();
  if (!handle || !view) throw new Error('no editor mounted');
  return {
    fixture,
    host,
    element,
    handle,
    view,
    changes: host.changes,
    rerender: (next) => {
      host.value.set(next);
      fixture.detectChanges();
    },
    unmount: () => fixture.destroy(),
  };
}

function settle(m: Mounted): void {
  vi.advanceTimersByTime(200);
  m.fixture.detectChanges();
}

function editorText(view: EditorView): string {
  return codeText(view.state.doc);
}

function select(view: EditorView, anchor: number, focus: number = anchor): void {
  view.dispatch(selectOffsets(view.state.tr, anchor, focus));
}

function typeAt(view: EditorView, offset: number, text: string): void {
  view.dispatch(insertTextAt(view.state.tr, offset, offset, text));
}

function key(view: EditorView, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { cancelable: true, bubbles: true, ...init });
  view.dom.dispatchEvent(event);
  return event;
}

function caret(view: EditorView) {
  return selectionOffsets(view.state);
}

/** Every bundled theme's styles.css, tokens.json and theme.json, read from the repository (a spec runs in Node, from its root). */
function bundledFiles(): [string, string, CodeEditorLanguage][] {
  const dir = join(cwd(), 'themes/bundled');
  const out: [string, string, CodeEditorLanguage][] = [];
  for (const theme of readdirSync(dir)) {
    const themeDir = join(dir, theme);
    if (!statSync(themeDir).isDirectory()) continue;
    for (const file of ['styles.css', 'tokens.json', 'theme.json']) {
      const full = join(themeDir, file);
      if (existsSync(full)) out.push([`${theme}/${file}`, readFileSync(full, 'utf8'), file.endsWith('.css') ? 'css' : 'json']);
    }
  }
  return out;
}

beforeAll(() => {
  // jsdom has no layout; ProseMirror asks a Range for its rectangles when it scrolls the caret into view.
  const rect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect;
  Range.prototype.getBoundingClientRect ??= rect;
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  clearBody();
});

describe('fidelity', () => {
  const files = bundledFiles();

  it('finds the bundled theme files', () => {
    // Old School has no stylesheet of its own.
    expect(files.filter(([name]) => name.endsWith('styles.css')).length).toBeGreaterThanOrEqual(5);
    expect(files.filter(([name]) => name.endsWith('tokens.json')).length).toBeGreaterThanOrEqual(6);
    expect(files.filter(([name]) => name.endsWith('theme.json')).length).toBeGreaterThanOrEqual(6);
  });

  const samples: [string, string, CodeEditorLanguage][] = [
    ...files,
    ['tabs', 'a {\n\tcolor: red;\n\t\tbackground: blue;\n}\n', 'css'],
    ['CRLF', '{\r\n  "a": 1,\r\n  "b": [\r\n    true\r\n  ]\r\n}\r\n', 'json'],
    ['no final newline', '{\n  "a": 1\n}', 'json'],
    ['empty', '', 'css'],
    ['only a newline', '\n', 'css'],
    ['blank lines at the end', 'a {}\n\n\n', 'css'],
    ['trailing spaces and a lone CR', 'a {   \n  color: red;\r  }\n', 'css'],
    ['CRLF with no final newline', 'a {\r\n\tcolor: red;\r\n}', 'css'],
    ['characters beyond ASCII', '{\n  "name": "Zoë — “quoted” 🪶",\n  "nbsp": "a\u00a0b"\n}\n', 'json'],
  ];

  it.each(samples)('%s comes back byte for byte, and mounting emits nothing', (_name, text, language) => {
    const m = mount(text, language);
    settle(m);
    m.handle.flush();
    expect(m.changes).toEqual([]);

    // What it holds is the text, in the editor's own line endings.
    expect(editorText(m.view)).toBe(text.replace(/\r\n/g, '\n'));
    // And what it draws is that text too: nothing is added to or dropped from the page.
    expect(m.view.dom.querySelector('code')?.textContent).toBe(text.replace(/\r\n/g, '\n'));

    // An edit undone hands back nothing new either.
    typeAt(m.view, 0, 'x');
    typeAt(m.view, 1, '');
    m.view.dispatch(applyTextEdits(m.view.state.tr, [{ from: 0, to: 1, insert: '' }]));
    settle(m);
    m.handle.flush();
    expect(m.changes).toEqual([]);

    // An edit at the very end hands the whole file back, the rest of it untouched.
    typeAt(m.view, editorText(m.view).length, 'x');
    m.handle.flush();
    expect(m.changes).toEqual([text + 'x']);
    m.unmount();
  });

  it('hands an edit back in the file’s own line endings', () => {
    const text = '{\r\n  "a": 1\r\n}\r\n';
    const m = mount(text, 'json');
    settle(m);
    typeAt(m.view, text.replace(/\r\n/g, '\n').indexOf('1') + 1, ',\n  "b": 2');
    settle(m);
    expect(m.changes).toEqual(['{\r\n  "a": 1,\r\n  "b": 2\r\n}\r\n']);
    m.unmount();
  });

  // What React's editor emits for each of these with nothing typed, recorded
  // from it (`components/code-editor/CodeEditor.tsx`, Lexical): a bug there,
  // ported as it behaves.
  it.each([
    ['a stray CR before each CRLF', 'a {\r\r\n  color: red;\r\r\n}\r\n', 'a {\n  color: red;\n}\n', 'a {\r\n  color: red;\r\n}\r\n'],
    ['mixed endings, a tie', 'a\r\nb\rc\n', 'a\nb\rc\n', 'a\nb\rc\n'],
    ['mixed endings, a tie, ending in a CR', 'a {\r\n}\n\r', 'a {\n}\n\r', 'a {\n}\n\r'],
  ])('%s: a pause after mounting it hands back what React hands back, with nothing typed', (_name, text, held, emitted) => {
    const m = mount(text);
    expect(editorText(m.view)).toBe(held);
    vi.advanceTimersByTime(49);
    expect(m.changes).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(m.changes).toEqual([emitted]);
    // Once, and its echo changes nothing.
    m.rerender(emitted);
    settle(m);
    m.handle.flush();
    expect(m.changes).toEqual([emitted]);
    expect(editorText(m.view)).toBe(held);
    m.unmount();
  });

  it('does the same when such a file replaces the document, and flush brings it forward', () => {
    const m = mount('a {}\n');
    settle(m);
    expect(m.changes).toEqual([]);
    m.rerender('a\r\nb\rc\n');
    expect(m.changes).toEqual([]);
    m.handle.flush();
    expect(m.changes).toEqual(['a\nb\rc\n']);
    m.unmount();
  });

  it.each([
    ['LF', 'a {\n\tcolor: red;\n}\n'],
    ['CRLF', 'a {\r\n  color: red;\r\n}\r\n'],
    ['a lone CR', 'a {\n  color: red;\r  }\n'],
    ['empty', ''],
  ])('a clean file (%s) emits nothing: not on mounting, on flush, when it replaces the document, or on unmounting', (_name, text) => {
    const m = mount(text);
    vi.advanceTimersByTime(1000);
    m.handle.flush();
    m.rerender('b {}\n');
    vi.advanceTimersByTime(1000);
    m.rerender(text);
    m.handle.flush();
    vi.advanceTimersByTime(1000);
    m.rerender('c {}\n');
    m.unmount();
    expect(m.changes).toEqual([]);
  });

  it('insertAtCursor drops a CR before a CRLF as the parent’s text does', () => {
    const m = mount('a {}\n');
    settle(m);
    m.handle.insertAtCursor('b\r\r\nc\rd');
    expect(editorText(m.view)).toBe('a {}\nb\nc\rd');
    m.unmount();
  });

  it('debounces, and flush emits a pending change at once', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    expect(m.changes).toEqual([]);
    m.handle.flush();
    expect(m.changes).toEqual(['ba {}\n']);
    vi.advanceTimersByTime(500);
    expect(m.changes).toHaveLength(1);
    m.unmount();
  });

  it('waits out the whole pause after the last key', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    vi.advanceTimersByTime(40);
    typeAt(m.view, 1, 'c');
    vi.advanceTimersByTime(40);
    expect(m.changes).toEqual([]);
    vi.advanceTimersByTime(10);
    expect(m.changes).toEqual(['bca {}\n']);
    m.unmount();
  });

  it('emits a pending change when it unmounts', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    m.unmount();
    expect(m.changes).toEqual(['ba {}\n']);
  });

  it('emits a pending change when it is taken off the page', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    m.host.shown.set(false);
    m.fixture.detectChanges();
    expect(m.changes).toEqual(['ba {}\n']);
    m.unmount();
  });

  it('emits a pending change at once when the wait changes', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    m.host.debounceMs.set(400);
    m.fixture.detectChanges();
    expect(m.changes).toEqual(['ba {}\n']);
    m.unmount();
  });
});

describe('a value from outside', () => {
  it('leaves the document and caret alone when it is what the editor last emitted', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    m.handle.flush();
    const emitted = m.changes[0];
    select(m.view, 3);
    const before = m.view.state;
    m.rerender(emitted);
    settle(m);
    expect(m.view.state).toBe(before);
    expect(editorText(m.view)).toBe('ba {}\n');
    expect(caret(m.view)).toEqual({ anchor: 3, focus: 3 });
    // The edit can still be undone: the echo did not clear the history.
    expect(undo(m.view.state, m.view.dispatch)).toBe(true);
    expect(editorText(m.view)).toBe('a {}\n');
    m.unmount();
  });

  it('replaces the document when it differs, emits nothing, and cannot be undone into the old file', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'x');
    m.handle.flush();
    expect(m.changes).toEqual(['xa {}\n']);
    m.rerender('b {\r\n  color: red;\r\n}\r\n');
    settle(m);
    expect(editorText(m.view)).toBe('b {\n  color: red;\n}\n');
    expect(m.changes).toHaveLength(1);
    expect(undo(m.view.state, m.view.dispatch)).toBe(false);
    settle(m);
    expect(editorText(m.view)).toBe('b {\n  color: red;\n}\n');
    // Its line endings are the new file's.
    typeAt(m.view, editorText(m.view).length, 'c {}\n');
    m.handle.flush();
    expect(m.changes[1]).toBe('b {\r\n  color: red;\r\n}\r\nc {}\r\n');
    m.unmount();
  });

  it('drops a change still waiting when the document is replaced', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'x');
    m.rerender('b {}\n');
    settle(m);
    m.handle.flush();
    expect(m.changes).toEqual([]);
    expect(editorText(m.view)).toBe('b {}\n');
    m.unmount();
  });

  it('keeps the caret where it was, held to the new text', () => {
    const m = mount('a {\n  color: red;\n}\n');
    settle(m);
    select(m.view, 6, 18);
    m.rerender('b {}\n');
    expect(caret(m.view)).toEqual({ anchor: 5, focus: 5 });
    m.rerender('a {\n  color: blue;\n}\n');
    expect(caret(m.view)).toEqual({ anchor: 5, focus: 5 });
    m.unmount();
  });

  it('takes the new file’s indent unit and line count', () => {
    const m = mount('a {\n  color: red;\n}\n');
    settle(m);
    m.rerender('a {\n\tcolor: red;\n\tb {\n\t}\n}\n');
    select(m.view, 0);
    key(m.view, { key: 'Tab' });
    expect(editorText(m.view)).toBe('\ta {\n\tcolor: red;\n\tb {\n\t}\n}\n');
    m.fixture.detectChanges();
    expect(m.element.querySelector('.qt-code-editor-line-numbers')?.textContent).toBe('1\n2\n3\n4\n5\n6');
    m.unmount();
  });
});

describe('keyboard', () => {
  it('Tab indents by the file’s unit and Shift+Tab outdents', () => {
    const m = mount('a {\n    color: red;\n}\n');
    settle(m);
    select(m.view, 0, 6);
    const tab = key(m.view, { key: 'Tab' });
    expect(tab.defaultPrevented).toBe(true);
    expect(editorText(m.view)).toBe('    a {\n        color: red;\n}\n');
    // The selection survives the re-highlight, now over the indented text.
    expect(caret(m.view)).toEqual({ anchor: 0, focus: 14 });
    key(m.view, { key: 'Tab', shiftKey: true });
    expect(editorText(m.view)).toBe('a {\n    color: red;\n}\n');
    m.unmount();
  });

  it('Escape then Tab leaves the editor without indenting', () => {
    const m = mount('a {}\n');
    settle(m);
    select(m.view, 0);
    key(m.view, { key: 'Escape' });
    const tab = key(m.view, { key: 'Tab' });
    expect(tab.defaultPrevented).toBe(false);
    expect(editorText(m.view)).toBe('a {}\n');
    // The next Tab indents again.
    const again = key(m.view, { key: 'Tab' });
    expect(again.defaultPrevented).toBe(true);
    expect(editorText(m.view)).toBe('  a {}\n');
    m.unmount();
  });

  it('Escape then Shift then Tab still leaves, and any other key disarms it', () => {
    const m = mount('a {}\n');
    settle(m);
    select(m.view, 0);
    key(m.view, { key: 'Escape' });
    key(m.view, { key: 'Shift', shiftKey: true });
    expect(key(m.view, { key: 'Tab', shiftKey: true }).defaultPrevented).toBe(false);
    key(m.view, { key: 'Escape' });
    key(m.view, { key: 'ArrowRight' });
    expect(key(m.view, { key: 'Tab' }).defaultPrevented).toBe(true);
    m.unmount();
  });

  it('Enter keeps the line’s indentation', () => {
    const m = mount('a {\n  color: red;\n}\n');
    settle(m);
    select(m.view, 'a {\n  color: red;'.length);
    key(m.view, { key: 'Enter' });
    expect(editorText(m.view)).toBe('a {\n  color: red;\n  \n}\n');
    expect(caret(m.view)).toEqual({ anchor: 20, focus: 20 });
    m.unmount();
  });

  it.each([
    ['css', 'a {}\n', 3, 'a {\n  \n}\n', 6],
    ['css', '\ta {}\n\tb {\n\t\tcolor: red;\n\t}\n', 4, '\ta {\n\t\t\n\t}\n\tb {\n\t\tcolor: red;\n\t}\n', 7],
    ['json', '{\n    "a": []\n}\n', 12, '{\n    "a": [\n        \n    ]\n}\n', 21],
    ['json', '{\n\t"a": {}\n}\n', 9, '{\n\t"a": {\n\t\t\n\t}\n}\n', 12],
  ] as const)('Enter between a brace pair opens an indented line (%s, %#)', (language, text, at, after, caretAt) => {
    const m = mount(text, language);
    settle(m);
    select(m.view, at);
    const enter = key(m.view, { key: 'Enter' });
    expect(enter.defaultPrevented).toBe(true);
    expect(editorText(m.view)).toBe(after);
    expect(caret(m.view)).toEqual({ anchor: caretAt, focus: caretAt });
    m.unmount();
  });

  it('Enter after a brace inside a string keeps the indent and adds none', () => {
    const css = mount('a {\n  content: "{";\n}\n');
    settle(css);
    select(css.view, 'a {\n  content: "{'.length);
    key(css.view, { key: 'Enter' });
    expect(editorText(css.view)).toBe('a {\n  content: "{\n  ";\n}\n');
    css.unmount();
    clearBody();
    const json = mount('{\n  "a": "[]"\n}\n', 'json');
    settle(json);
    select(json.view, '{\n  "a": "['.length);
    key(json.view, { key: 'Enter' });
    expect(editorText(json.view)).toBe('{\n  "a": "[\n  ]"\n}\n');
    json.unmount();
  });

  it('Enter over a selection replaces it, then indents after the brace', () => {
    const m = mount('a {color: red;}\n');
    settle(m);
    select(m.view, 3, 14);
    key(m.view, { key: 'Enter' });
    expect(editorText(m.view)).toBe('a {\n  \n}\n');
    expect(caret(m.view)).toEqual({ anchor: 6, focus: 6 });
    m.unmount();
  });

  it('a closing brace typed on a line of indentation steps out one unit', () => {
    const css = mount('a {\n\tcolor: red;\n\t\n');
    settle(css);
    select(css.view, 'a {\n\tcolor: red;\n\t'.length);
    const brace = key(css.view, { key: '}' });
    expect(brace.defaultPrevented).toBe(true);
    expect(editorText(css.view)).toBe('a {\n\tcolor: red;\n}\n');
    expect(caret(css.view)).toEqual({ anchor: 18, focus: 18 });
    css.unmount();
    clearBody();

    const json = mount('{\n  "a": [\n    1\n    \n}\n', 'json');
    settle(json);
    select(json.view, '{\n  "a": [\n    1\n    '.length);
    key(json.view, { key: ']' });
    expect(editorText(json.view)).toBe('{\n  "a": [\n    1\n  ]\n}\n');
    json.unmount();
  });

  it('a closing brace anywhere else is left to ordinary typing', () => {
    const m = mount('a {\n  color: red; \n  /* x\n    \n  */\n');
    settle(m);
    select(m.view, 'a {\n  color: red; '.length);
    expect(key(m.view, { key: '}' }).defaultPrevented).toBe(false);
    // Inside a comment.
    select(m.view, 'a {\n  color: red; \n  /* x\n    '.length);
    expect(key(m.view, { key: '}' }).defaultPrevented).toBe(false);
    expect(editorText(m.view)).toBe('a {\n  color: red; \n  /* x\n    \n  */\n');
    m.unmount();
  });

  it('a read-only editor does not step a brace out, indent or break a line', () => {
    const m = mount('a {\n  \n', 'css', (host) => host.readOnly.set(true));
    settle(m);
    select(m.view, 6);
    expect(key(m.view, { key: '}' }).defaultPrevented).toBe(false);
    expect(key(m.view, { key: 'Tab' }).defaultPrevented).toBe(false);
    expect(key(m.view, { key: 'Enter' }).defaultPrevented).toBe(false);
    expect(editorText(m.view)).toBe('a {\n  \n');
    m.handle.insertAtCursor('x');
    expect(editorText(m.view)).toBe('a {\n  \n');
    m.unmount();
  });

  it('undo takes back an Enter and its indentation in one step', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    vi.advanceTimersByTime(1500);
    select(m.view, 4);
    key(m.view, { key: 'Enter' });
    expect(editorText(m.view)).toBe('ba {\n  \n}\n');
    undo(m.view.state, m.view.dispatch);
    settle(m);
    expect(editorText(m.view)).toBe('ba {}\n');
    m.unmount();
  });

  it('undo takes back a stepped-out brace and puts the indentation back', () => {
    const m = mount('a {\n  color: red;\n\n');
    settle(m);
    typeAt(m.view, 18, '  ');
    vi.advanceTimersByTime(1500);
    select(m.view, 20);
    key(m.view, { key: '}' });
    expect(editorText(m.view)).toBe('a {\n  color: red;\n}\n');
    undo(m.view.state, m.view.dispatch);
    settle(m);
    expect(editorText(m.view)).toBe('a {\n  color: red;\n  \n');
    m.unmount();
  });

  it('undo and redo are the editor’s own, on their keys', () => {
    const m = mount('a {}\n');
    settle(m);
    typeAt(m.view, 0, 'b');
    vi.advanceTimersByTime(1500);
    expect(key(m.view, { key: 'z', ctrlKey: true }).defaultPrevented).toBe(true);
    settle(m);
    expect(editorText(m.view)).toBe('a {}\n');
    expect(m.changes).toEqual(['ba {}\n', 'a {}\n']);
    redo(m.view.state, m.view.dispatch);
    settle(m);
    expect(editorText(m.view)).toBe('ba {}\n');
    expect(m.changes).toEqual(['ba {}\n', 'a {}\n', 'ba {}\n']);
    key(m.view, { key: 'z', ctrlKey: true });
    key(m.view, { key: 'y', ctrlKey: true });
    expect(editorText(m.view)).toBe('ba {}\n');
    key(m.view, { key: 'z', ctrlKey: true });
    key(m.view, { key: 'Z', keyCode: 90, ctrlKey: true, shiftKey: true });
    expect(editorText(m.view)).toBe('ba {}\n');
    m.unmount();
  });

  it('keeps one code block when everything is selected and replaced', () => {
    const m = mount('a {}\nb {}\n');
    settle(m);
    select(m.view, 0, editorText(m.view).length);
    m.view.dispatch(m.view.state.tr.insertText('c'));
    settle(m);
    expect(m.view.state.doc.childCount).toBe(1);
    expect(m.view.state.doc.firstChild?.type.name).toBe('code');
    expect(editorText(m.view)).toBe('c');
    expect(m.changes).toEqual(['c']);
    // And when everything is deleted.
    select(m.view, 0, 1);
    m.view.dispatch(m.view.state.tr.deleteSelection());
    expect(m.view.state.doc.childCount).toBe(1);
    expect(editorText(m.view)).toBe('');
    m.unmount();
  });
});

describe('handle and markers', () => {
  it('insertAtCursor replaces the selection and revealLine moves the caret', () => {
    const m = mount('a {\n  color: red;\n}\n');
    settle(m);
    select(m.view, 13, 16);
    m.handle.insertAtCursor('var(--x)');
    settle(m);
    expect(editorText(m.view)).toBe('a {\n  color: var(--x);\n}\n');
    expect(caret(m.view)).toEqual({ anchor: 21, focus: 21 });
    expect(document.activeElement).toBe(m.view.dom);
    m.handle.revealLine(3);
    settle(m);
    expect(caret(m.view)).toEqual({ anchor: 23, focus: 23 });
    // A line past the end is the last line; a line before the first is the first.
    m.handle.revealLine(99);
    expect(caret(m.view)).toEqual({ anchor: 25, focus: 25 });
    m.handle.revealLine(0);
    expect(caret(m.view)).toEqual({ anchor: 0, focus: 0 });
    m.unmount();
  });

  it('insertAtCursor puts text at the end of an editor that has had no caret, in the editor’s line endings', () => {
    const m = mount('a {}\r\n');
    settle(m);
    m.handle.insertAtCursor('b {\r\n}\r\n');
    expect(editorText(m.view)).toBe('a {}\nb {\n}\n');
    m.handle.flush();
    expect(m.changes).toEqual(['a {}\r\nb {\r\n}\r\n']);
    m.unmount();
  });

  it('revealLine without focus moves neither the caret nor the focus', () => {
    const m = mount('a {\n  color: red;\n}\n');
    settle(m);
    select(m.view, 2);
    m.handle.revealLine(3, { focus: false });
    expect(caret(m.view)).toEqual({ anchor: 2, focus: 2 });
    expect(document.activeElement).not.toBe(m.view.dom);
    m.unmount();
  });

  it('focus takes the keyboard without moving the caret, and scrollElement is the scrolling area', () => {
    const m = mount('a {\n  color: red;\n}\n');
    settle(m);
    select(m.view, 7);
    m.handle.focus();
    expect(document.activeElement).toBe(m.view.dom);
    expect(caret(m.view)).toEqual({ anchor: 7, focus: 7 });
    expect(m.handle.scrollElement()).toBe(m.element.querySelector('.qt-code-editor-scroll'));
    m.unmount();
  });

  it('shows each marker in the gutter and the list, and a list entry moves to its line', () => {
    const m = mount('a {\n  colr: red;\n}\n', 'css', (host) =>
      host.markers.set([
        { line: 2, severity: 'error', message: 'Unknown property' },
        { line: 9, severity: 'warning', message: 'Past the end' },
      ]),
    );
    settle(m);
    expect(m.element.querySelector('button[aria-label="Line 2: Error: Unknown property"]')).not.toBeNull();
    // A line past the end is shown on the last line.
    expect(m.element.querySelector('button[aria-label="Line 4: Warning: Past the end"]')).not.toBeNull();
    const list = m.element.querySelector('ul[aria-label="Problems in this file"]');
    const entry = Array.from(list?.querySelectorAll('button') ?? []).find((b) => b.textContent?.includes('Unknown property'));
    entry?.click();
    settle(m);
    expect(caret(m.view)).toEqual({ anchor: 4, focus: 4 });
    // A gutter marker does the same.
    m.element.querySelector<HTMLButtonElement>('button[aria-label="Line 4: Warning: Past the end"]')?.click();
    expect(caret(m.view)).toEqual({ anchor: 19, focus: 19 });
    m.unmount();
  });

  it('names the editor and states how to leave it', () => {
    const m = mount('a {}\n');
    const box = m.element.querySelector('[role="textbox"]');
    expect(box?.getAttribute('aria-label')).toBe('Source');
    const description = document.getElementById(box?.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toBe('Tab indents and Shift+Tab outdents. To step out of the editor, press Escape and then Tab.');
    expect(description?.className).toBe('sr-only');
    m.unmount();
  });

  it('highlights CSS and JSON tokens with the qt-code-token classes', () => {
    const css = mount('a { color: red; } /* note */\n', 'css');
    settle(css);
    expect(document.querySelector('.qt-code-token-selector')?.textContent).toBe('a');
    expect(document.querySelector('.qt-code-token-property')?.textContent).toBe('color');
    expect(document.querySelector('.qt-code-token-comment')?.textContent).toBe('/* note */');
    css.unmount();
    clearBody();
    const json = mount('{"a": 1, "b": true}\n', 'json');
    settle(json);
    expect(document.querySelector('.qt-code-token-property')?.textContent).toBe('"a"');
    expect(document.querySelector('.qt-code-token-number')?.textContent).toBe('1');
    expect(document.querySelector('.qt-code-token-keyword')?.textContent).toBe('true');
    json.unmount();
  });
});

describe('markup', () => {
  it('draws React’s elements, classes and attributes', () => {
    const m = mount('a {\n  color: red;\n}', 'css');
    settle(m);
    const root = m.element.querySelector('qt-code-editor');
    expect([...(root?.classList ?? [])].sort()).toEqual(['mt-2', 'qt-code-editor']);
    expect(root?.getAttribute('data-language')).toBe('css');
    expect(Array.from(root?.children ?? []).map((child) => `${child.tagName.toLowerCase()}.${child.className}`)).toEqual([
      'div.qt-code-editor-scroll',
      'p.sr-only',
    ]);

    const scroll = root?.querySelector<HTMLElement>('.qt-code-editor-scroll');
    expect(scroll?.style.minHeight).toBe('8rem');
    expect(scroll?.style.maxHeight).toBe('32rem');
    expect(scroll?.style.height).toBe('');
    const body = scroll?.firstElementChild;
    expect(body?.className).toBe('qt-code-editor-body');
    expect(Array.from(body?.children ?? []).map((child) => child.className)).toEqual(['qt-code-editor-gutter', 'qt-code-editor-text']);

    const numbers = body?.querySelector('pre');
    expect(numbers?.className).toBe('qt-code-editor-line-numbers');
    expect(numbers?.getAttribute('aria-hidden')).toBe('true');
    expect(numbers?.textContent).toBe('1\n2\n3');

    const content = body?.querySelector<HTMLElement>('.qt-code-editor-content');
    expect(content?.parentElement?.className).toBe('qt-code-editor-text');
    expect(content?.getAttribute('role')).toBe('textbox');
    expect(content?.getAttribute('contenteditable')).toBe('true');
    expect(content?.getAttribute('aria-label')).toBe('Source');
    expect(content?.hasAttribute('aria-labelledby')).toBe(false);
    expect(content?.getAttribute('aria-multiline')).toBe('true');
    expect(content?.hasAttribute('aria-readonly')).toBe(false);
    expect(content?.hasAttribute('aria-autocomplete')).toBe(false);
    expect(content?.hasAttribute('tabindex')).toBe(false);
    expect(content?.getAttribute('spellcheck')).toBe('false');
    expect(content?.getAttribute('autocapitalize')).toBe('off');
    expect(content?.getAttribute('autocorrect')).toBe('off');
    expect(content?.getAttribute('aria-describedby')).toBe(root?.querySelector('p.sr-only')?.id);

    const code = content?.firstElementChild;
    expect(content?.children.length).toBe(1);
    expect(code?.tagName).toBe('CODE');
    expect(code?.className).toBe('qt-code-editor-code');
    expect(code?.getAttribute('spellcheck')).toBe('false');
    expect(code?.getAttribute('data-language')).toBe('css');
    expect(code?.getAttribute('data-highlight-language')).toBe('css');

    // No problems: no list.
    expect(root?.querySelector('.qt-code-editor-problems')).toBeNull();
    expect(root?.querySelector('.qt-code-editor-marker')).toBeNull();
    m.unmount();
  });

  it('a read-only editor says so and cannot be typed in', () => {
    const m = mount('a {}\n', 'css', (host) => host.readOnly.set(true));
    const content = m.element.querySelector('.qt-code-editor-content');
    expect(content?.getAttribute('contenteditable')).toBe('false');
    expect(content?.getAttribute('aria-readonly')).toBe('true');
    expect(content?.getAttribute('aria-autocomplete')).toBe('none');
    expect(content?.getAttribute('tabindex')).toBe('-1');
    expect(content?.getAttribute('role')).toBe('textbox');

    m.host.readOnly.set(false);
    m.fixture.detectChanges();
    expect(content?.getAttribute('contenteditable')).toBe('true');
    expect(content?.hasAttribute('aria-readonly')).toBe(false);
    expect(content?.hasAttribute('tabindex')).toBe(false);
    select(m.view, 0);
    expect(key(m.view, { key: 'Tab' }).defaultPrevented).toBe(true);
    m.unmount();
  });

  it('takes its name from another element when given one', () => {
    const m = mount('a {}\n', 'css', (host) => {
      host.ariaLabelledBy.set('heading-1');
    });
    const content = m.element.querySelector('.qt-code-editor-content');
    expect(content?.getAttribute('aria-labelledby')).toBe('heading-1');
    expect(content?.hasAttribute('aria-label')).toBe(false);
    m.unmount();
  });

  it('a fixed height replaces the growing one', () => {
    const m = mount('a {}\n', 'css', (host) => host.height.set('20rem'));
    const scroll = m.element.querySelector<HTMLElement>('.qt-code-editor-scroll');
    expect(scroll?.style.height).toBe('20rem');
    expect(scroll?.style.minHeight).toBe('');
    expect(scroll?.style.maxHeight).toBe('');
    m.unmount();
  });

  it('draws a marker, its band and its list entry as React does', () => {
    const m = mount('a {\n  colr: red;\n}\n', 'css', (host) =>
      host.markers.set([
        { line: 2, severity: 'warning', message: 'Odd value' },
        { line: 2, severity: 'error', message: 'Unknown property' },
        { line: 1, severity: 'info', message: 'A note' },
      ]),
    );
    settle(m);
    const markers = Array.from(m.element.querySelectorAll<HTMLElement>('.qt-code-editor-gutter > button'));
    // One per line, the worst severity first, every message on it.
    expect(markers.map((marker) => [marker.className, marker.getAttribute('aria-label'), marker.getAttribute('type')])).toEqual([
      ['qt-code-editor-marker qt-code-editor-marker-info', 'Line 1: Note: A note', 'button'],
      ['qt-code-editor-marker qt-code-editor-marker-error', 'Line 2: Error: Unknown property; Odd value', 'button'],
    ]);
    expect(markers.map((marker) => marker.style.getPropertyValue('--qt-code-editor-marker-line'))).toEqual(['0', '1']);
    const icon = markers[1].firstElementChild;
    expect(icon?.className).toBe('qt-icon qt-code-editor-marker-icon');
    expect(icon?.getAttribute('data-icon')).toBe('alert-circle');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    const tooltip = markers[1].querySelector('.qt-code-editor-tooltip');
    expect(tooltip?.getAttribute('aria-hidden')).toBe('true');
    expect(Array.from(tooltip?.children ?? []).map((line) => [line.className, line.textContent])).toEqual([
      ['qt-code-editor-tooltip-line', 'Unknown property'],
      ['qt-code-editor-tooltip-line', 'Odd value'],
    ]);

    const bands = Array.from(m.element.querySelectorAll<HTMLElement>('.qt-code-editor-text > .qt-code-editor-band'));
    expect(bands.map((band) => [band.className, band.getAttribute('aria-hidden'), band.style.getPropertyValue('--qt-code-editor-marker-line')])).toEqual([
      ['qt-code-editor-band qt-code-editor-band-info', 'true', '0'],
      ['qt-code-editor-band qt-code-editor-band-error', 'true', '1'],
    ]);
    // The bands come before the text they sit behind.
    expect(m.element.querySelector('.qt-code-editor-text')?.lastElementChild?.className).toContain('qt-code-editor-content');

    const list = m.element.querySelector('ul.qt-code-editor-problems');
    expect(list?.getAttribute('aria-label')).toBe('Problems in this file');
    expect(list?.id).toMatch(/-problems$/);
    const entries = Array.from(list?.querySelectorAll('li > button') ?? []);
    expect(entries.map((entry) => entry.className)).toEqual([
      'qt-code-editor-problem qt-code-editor-problem-info',
      'qt-code-editor-problem qt-code-editor-problem-error',
      'qt-code-editor-problem qt-code-editor-problem-warning',
    ]);
    expect(Array.from(entries[1].children).map((child) => [child.className, child.textContent])).toEqual([
      ['qt-icon qt-code-editor-marker-icon', ''],
      ['sr-only', 'Error, '],
      ['qt-code-editor-problem-line', 'Line 2'],
      ['qt-code-editor-problem-message', 'Unknown property'],
    ]);
    expect(entries[2].firstElementChild?.getAttribute('data-icon')).toBe('alert-triangle');
    expect(entries[0].firstElementChild?.getAttribute('data-icon')).toBe('info');
    m.unmount();
  });

  it('numbers the lines as they are typed', () => {
    const m = mount('a {}');
    settle(m);
    const numbers = m.element.querySelector('.qt-code-editor-line-numbers');
    expect(numbers?.textContent).toBe('1');
    typeAt(m.view, 4, '\n\n');
    m.fixture.detectChanges();
    expect(numbers?.textContent).toBe('1\n2\n3');
    m.unmount();
  });

  it('follows the language on its root, and highlights in the language the document was opened as', () => {
    const m = mount('{"a": 1}\n', 'json');
    settle(m);
    m.host.language.set('css');
    m.fixture.detectChanges();
    expect(m.element.querySelector('qt-code-editor')?.getAttribute('data-language')).toBe('css');
    expect(m.view.dom.querySelector('code')?.getAttribute('data-language')).toBe('json');
    expect(m.view.dom.querySelector('.qt-code-token-property')?.textContent).toBe('"a"');
    // The next document is opened in the new language.
    m.rerender('a { color: red; }\n');
    expect(m.view.dom.querySelector('code')?.getAttribute('data-language')).toBe('css');
    expect(m.view.dom.querySelector('.qt-code-token-selector')?.textContent).toBe('a');
    m.unmount();
  });
});
