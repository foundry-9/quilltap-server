import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';

import { detectLineEnding, fromEditorText, toEditorText } from '@/lib/editor/code-text';

import {
  applyTextEdits,
  codeContent,
  codeSchema,
  codeText,
  createCodeDocument,
  heldText,
  insertTextAt,
  selectOffsets,
  selectionOffsets,
} from './code-document';

/** Texts as files hold them: every way a line can end, tabs, and the characters an editor is tempted to tidy. */
const FILES: [string, string][] = [
  ['LF', 'a {\n  color: red;\n}\n'],
  ['CRLF', '{\r\n  "a": 1,\r\n  "b": [\r\n    true\r\n  ]\r\n}\r\n'],
  ['CRLF, no final newline', 'a {\r\n\tcolor: red;\r\n}'],
  ['no final newline', '{\n  "a": 1\n}'],
  ['a final newline', '{\n  "a": 1\n}\n'],
  ['blank lines at the end', 'a {}\n\n\n'],
  ['blank lines at the start', '\n\n\na {}'],
  ['empty', ''],
  ['only a newline', '\n'],
  ['only a CRLF', '\r\n'],
  ['tabs', 'a {\n\tcolor: red;\n\t\tbackground: blue;\n}\n'],
  ['tabs and spaces mixed', ' \t \ta {\n\t  color: red; \t\n}\n'],
  ['trailing spaces', 'a {   \n  color: red;   \n}   \n'],
  ['a lone CR', 'a {   \n  color: red;\r  }\n'],
  ['only CRs', 'a\rb\rc\r'],
  ['a stray CR before a CRLF', 'a {\r\r\n  color: red;\r\r\n}\r\n'],
  ['a CR at each end', '\ra {}\r'],
  ['characters beyond ASCII', '{\n  "name": "Zoë — “quoted” 🪶",\n  "nbsp": "a\u00a0b",\n  "zero": "a\u200bb"\n}\n'],
  ['a form feed and a vertical tab', 'a {}\f\nb {}\v\n'],
  ['a byte order mark', '\ufeff{\n  "a": 1\n}\n'],
  ['one long line', '{' + '"k": 1, '.repeat(500) + '"z": 0}'],
];

describe('the code document', () => {
  it.each(FILES)('holds %s character for character and hands it back byte for byte', (_name, file) => {
    const text = toEditorText(file);
    const doc = createCodeDocument(text, 'css');
    doc.check();
    expect(codeText(doc)).toBe(text);
    // One position for each character, inside the one block.
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe('code');
    expect(doc.content.size).toBe(text.length + 2);
    expect(fromEditorText(codeText(doc), detectLineEnding(file))).toBe(file);
  });

  it.each(FILES)('draws %s as exactly its text', (_name, file) => {
    const text = toEditorText(file);
    const place = document.createElement('div');
    document.body.appendChild(place);
    const view = new EditorView(place, { state: EditorState.create({ doc: createCodeDocument(text, 'json') }) });
    const code = view.dom.querySelector('code');
    expect(code?.textContent).toBe(text);
    expect(code?.className).toBe('qt-code-editor-code');
    expect(code?.getAttribute('spellcheck')).toBe('false');
    expect(code?.getAttribute('data-language')).toBe('json');
    expect(code?.getAttribute('data-highlight-language')).toBe('json');
    view.destroy();
    place.remove();
  });

  it.each(FILES)('an edit and its opposite leave %s as it was', (_name, file) => {
    const text = toEditorText(file);
    let state = EditorState.create({ doc: createCodeDocument(text, 'css') });
    for (const at of [0, Math.floor(text.length / 2), text.length]) {
      state = state.apply(insertTextAt(state.tr, at, at, 'x\r\ty\n'));
      expect(codeText(state.doc)).toBe(text.slice(0, at) + 'x\r\ty\n' + text.slice(at));
      state = state.apply(applyTextEdits(state.tr, [{ from: at, to: at + 5, insert: '' }]));
      expect(codeText(state.doc)).toBe(text);
    }
    state.doc.check();
  });

  it('keeps a carriage return as a node of its own, one position wide', () => {
    const doc = createCodeDocument('a\r\rb\r', 'css');
    const kinds: string[] = [];
    doc.firstChild?.forEach((node) => kinds.push(node.isText ? `text:${node.text}` : node.type.name));
    expect(kinds).toEqual(['text:a', 'carriage_return', 'carriage_return', 'text:b', 'carriage_return']);
    expect(codeContent('').size).toBe(0);
    expect(codeContent('\r').size).toBe(1);
    expect(codeContent('ab').childCount).toBe(1);
  });

  it('has no node but the one block, its text and its carriage returns, and no marks', () => {
    expect(Object.keys(codeSchema.nodes).sort()).toEqual(['carriage_return', 'code', 'doc', 'text']);
    expect(Object.keys(codeSchema.marks)).toEqual([]);
    expect(() => codeSchema.nodes['doc'].createChecked(null, [])).toThrow();
  });
});

describe('heldText', () => {
  it('drops a CR that stands before a line break, once, and keeps every other', () => {
    expect(heldText('a\r\nb')).toBe('a\nb');
    expect(heldText('a\r\r\nb')).toBe('a\r\nb');
    expect(heldText('a\rb\n\rc\r')).toBe('a\rb\n\rc\r');
    expect(heldText('')).toBe('');
  });
});

describe('offsets', () => {
  it('selects by text offset, and reads the selection back', () => {
    let state = EditorState.create({ doc: createCodeDocument('a {\n\tb\r}\n', 'css') });
    state = state.apply(selectOffsets(state.tr, 2, 7));
    expect(selectionOffsets(state)).toEqual({ anchor: 2, focus: 7 });
    expect(state.doc.textBetween(state.selection.from, state.selection.to, '')).toBe('{\n\tb\r');
    // Backwards.
    state = state.apply(selectOffsets(state.tr, 7, 2));
    expect(selectionOffsets(state)).toEqual({ anchor: 7, focus: 2 });
    // Past either end lands at that end.
    state = state.apply(selectOffsets(state.tr, -3, 99));
    expect(selectionOffsets(state)).toEqual({ anchor: 0, focus: 9 });
  });

  it('applies edits ordered last-first, each where the plan put it', () => {
    const state = EditorState.create({ doc: createCodeDocument('a\nb\nc', 'css') });
    const next = state.apply(
      applyTextEdits(state.tr, [
        { from: 4, to: 5, insert: '\tC' },
        { from: 2, to: 3, insert: '' },
        { from: 0, to: 0, insert: '  ' },
      ]),
    );
    expect(codeText(next.doc)).toBe('  a\n\n\tC');
  });

  it('inserts over a selection in either direction and leaves the caret after the text', () => {
    const state = EditorState.create({ doc: createCodeDocument('color: red;', 'css') });
    for (const [anchor, focus] of [
      [7, 10],
      [10, 7],
    ]) {
      const next = state.apply(insertTextAt(state.tr, anchor, focus, 'blue'));
      expect(codeText(next.doc)).toBe('color: blue;');
      expect(selectionOffsets(next)).toEqual({ anchor: 11, focus: 11 });
    }
  });

  it('an empty document can be typed into and emptied again', () => {
    let state = EditorState.create({ doc: createCodeDocument('', 'css') });
    expect(selectionOffsets(state)).toEqual({ anchor: 0, focus: 0 });
    state = state.apply(insertTextAt(state.tr, 0, 0, 'a'));
    state = state.apply(applyTextEdits(state.tr, [{ from: 0, to: 1, insert: '' }]));
    expect(codeText(state.doc)).toBe('');
    state.doc.check();
  });
});

describe('typing read back from the page', () => {
  function typed(text: string, find: string, replacement: string): string {
    const place = document.createElement('div');
    document.body.appendChild(place);
    const view = new EditorView(place, { state: EditorState.create({ doc: createCodeDocument(text, 'css') }) });
    const walker = document.createTreeWalker(view.dom, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    while (node && !node.data.includes(find)) node = walker.nextNode() as Text | null;
    if (!node) throw new Error(`no text node holds ${JSON.stringify(find)}`);
    // What a browser does when a key is typed: the text node changes, and ProseMirror reads the change back.
    node.data = node.data.replace(find, replacement);
    (view as unknown as { domObserver: { flush: () => void } }).domObserver.flush();
    const out = codeText(view.state.doc);
    view.destroy();
    place.remove();
    return out;
  }

  it('reads a typed character into the text', () => {
    expect(typed('a {\n  color: red;\n}\n', 'red', 'redx')).toBe('a {\n  color: redx;\n}\n');
  });

  it('keeps the tabs, the line breaks and the spaces around what was typed', () => {
    expect(typed('a {\n\tcolor: red;  \n\n}\n', 'red', 'blue')).toBe('a {\n\tcolor: blue;  \n\n}\n');
  });

  it('does not turn a carriage return beside the typing into a line break', () => {
    expect(typed('a {\n  color: red;\r  }\n', 'red;', 'red;x')).toBe('a {\n  color: red;x\r  }\n');
    expect(typed('a {\r\n  top: 0;\r\n}\r\n', 'a {', 'ab {')).toBe('ab {\r\n  top: 0;\r\n}\r\n');
    expect(typed('a\rb', 'b', 'bc')).toBe('a\rbc');
  });
});
