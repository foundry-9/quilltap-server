import { EditorState, type Transaction } from 'prosemirror-state';

import { CODE_TOKEN_CLASSES } from '@/lib/editor/code-token-classes';

import { applyTextEdits, codeText, createCodeDocument } from './code-document';
import { classOfPiece, decorationsOf, highlightKey, highlightPlugin, tokenTypeLookup, tokenizeToPieces, type CodePiece } from './highlight';

/**
 * The pieces React's `tokenizeToPieces` (`components/code-editor/tokenizer.ts`)
 * makes of each text, recorded from it: `[from, to, type]`. The Angular
 * tokenizer must cut the same text into the same pieces, because the pieces
 * are both the colours and what the brace indentation asks.
 */
const RECORDED: { language: string; text: string; pieces: [number, number, string | undefined][] }[] = [
  {
    language: 'css',
    text: "a {\n\tcolor: red;\n}\n/* note\n\tmore */\n@media (min-width: 1px) { a[href=\"x\"] { content: \"{\"; background: url(a.png) !important; } }",
    // prettier-ignore
    pieces: [[0, 1, 'selector'], [1, 2, undefined], [2, 3, 'punctuation'], [3, 4, undefined], [4, 5, undefined], [5, 10, 'property'], [10, 11, 'punctuation'], [11, 15, undefined], [15, 16, 'punctuation'], [16, 17, undefined], [17, 18, 'punctuation'], [18, 19, undefined], [19, 26, 'comment'], [26, 27, undefined], [27, 28, undefined], [28, 35, 'comment'], [35, 36, undefined], [36, 42, 'rule'], [42, 43, 'atrule'], [43, 44, 'punctuation'], [44, 53, 'property'], [53, 54, 'punctuation'], [54, 58, 'atrule'], [58, 59, 'punctuation'], [59, 60, undefined], [60, 61, 'punctuation'], [61, 62, undefined], [62, 73, 'selector'], [73, 74, undefined], [74, 75, 'punctuation'], [75, 76, undefined], [76, 83, 'property'], [83, 84, 'punctuation'], [84, 85, undefined], [85, 88, 'string'], [88, 89, 'punctuation'], [89, 90, undefined], [90, 100, 'property'], [100, 101, 'punctuation'], [101, 102, undefined], [102, 105, 'function'], [105, 106, 'punctuation'], [106, 111, 'url'], [111, 112, 'punctuation'], [112, 113, undefined], [113, 123, 'important'], [123, 124, 'punctuation'], [124, 125, undefined], [125, 126, 'punctuation'], [126, 127, undefined], [127, 128, 'punctuation']],
  },
  {
    language: 'json',
    text: "{\n\t\"a\": [1, true, null, \"x\\n\"],\n  \"b\": {\"c\": -1.5e3}\n}\n",
    // prettier-ignore
    pieces: [[0, 1, 'punctuation'], [1, 2, undefined], [2, 3, undefined], [3, 6, 'property'], [6, 7, 'operator'], [7, 8, undefined], [8, 9, 'punctuation'], [9, 10, 'number'], [10, 11, 'punctuation'], [11, 12, undefined], [12, 16, 'boolean'], [16, 17, 'punctuation'], [17, 18, undefined], [18, 22, 'null'], [22, 23, 'punctuation'], [23, 24, undefined], [24, 29, 'string'], [29, 30, 'punctuation'], [30, 31, 'punctuation'], [31, 32, undefined], [32, 34, undefined], [34, 37, 'property'], [37, 38, 'operator'], [38, 39, undefined], [39, 40, 'punctuation'], [40, 43, 'property'], [43, 44, 'operator'], [44, 45, undefined], [45, 51, 'number'], [51, 52, 'punctuation'], [52, 53, undefined], [53, 54, 'punctuation'], [54, 55, undefined]],
  },
  {
    language: 'css',
    text: "a {   \n  color: red;\r  }\n",
    // prettier-ignore
    pieces: [[0, 1, 'selector'], [1, 2, undefined], [2, 3, 'punctuation'], [3, 6, undefined], [6, 7, undefined], [7, 9, undefined], [9, 14, 'property'], [14, 15, 'punctuation'], [15, 19, undefined], [19, 20, 'punctuation'], [20, 23, undefined], [23, 24, 'punctuation'], [24, 25, undefined]],
  },
];

function state(text: string, language: string): EditorState {
  return EditorState.create({ doc: createCodeDocument(text, language), plugins: [highlightPlugin(language)] });
}

/** Every decoration as `[text offset from, text offset to, class]`, in order. */
function drawn(s: EditorState): [number, number, string][] {
  const set = highlightKey.getState(s)?.decorations;
  if (!set) throw new Error('no highlight state');
  return set
    .find()
    .map((decoration): [number, number, string] => [
      decoration.from - 1,
      decoration.to - 1,
      ((decoration as unknown as { type: { attrs: { class: string } } }).type.attrs.class),
    ])
    .sort((a, b) => a[0] - b[0]);
}

function expected(text: string, language: string): [number, number, string][] {
  return tokenizeToPieces(text, language).flatMap((piece): [number, number, string][] => {
    const tokenClass = classOfPiece(piece);
    return tokenClass ? [[piece.from, piece.to, tokenClass]] : [];
  });
}

/** A small deterministic generator, so a failure can be run again. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('tokenizeToPieces', () => {
  it.each(RECORDED)('cuts $language text into the pieces React’s tokenizer makes', ({ language, text, pieces }) => {
    expect(tokenizeToPieces(text, language).map((piece) => [piece.from, piece.to, piece.type])).toEqual(pieces);
  });

  it.each([
    ['css', ''],
    ['css', '\n'],
    ['css', 'a {\n\tcolor: red;\n}\n'],
    ['css', 'a {   \n  color: red;\r  }\n'],
    ['json', '{\n  "a": [1, 2, {"b": null}],\n\t"c": "tab\there"\n}'],
    ['json', '\t\t\n\n\t'],
    ['text', 'no grammar\n\tat all'],
  ])('the pieces of %s text cover it end to end (%#)', (language, text) => {
    const pieces = tokenizeToPieces(text, language);
    let at = 0;
    for (const piece of pieces) {
      expect(piece.from).toBe(at);
      expect(piece.to).toBeGreaterThan(piece.from);
      at = piece.to;
    }
    expect(at).toBe(text.length);
  });

  it('gives a line break and a tab a piece of their own, with no type, even inside a token', () => {
    const text = '/* a\n\tb */';
    expect(tokenizeToPieces(text, 'css').map((piece) => [text.slice(piece.from, piece.to), piece.type])).toEqual([
      ['/* a', 'comment'],
      ['\n', undefined],
      ['\t', undefined],
      ['b */', 'comment'],
    ]);
  });

  it('a language Prism has no grammar for is plain text', () => {
    expect(tokenizeToPieces('a {}', 'nonesuch')).toEqual([{ from: 0, to: 4, type: undefined }]);
  });

  it('reads a quoted brace in CSS as a string, not a selector', () => {
    const text = 'a {\n  content: "{";\n}';
    const typeAt = tokenTypeLookup(tokenizeToPieces(text, 'css'));
    expect(typeAt(text.indexOf('"{"') + 1)).toBe('string');
    expect(typeAt(2)).toBe('punctuation');
  });
});

describe('tokenTypeLookup', () => {
  it('answers for every offset, and undefined outside the text', () => {
    const text = '{"a": 1}';
    const pieces = tokenizeToPieces(text, 'json');
    const typeAt = tokenTypeLookup(pieces);
    expect([...text].map((_, offset) => typeAt(offset))).toEqual([
      'punctuation',
      'property',
      'property',
      'property',
      'operator',
      undefined,
      'number',
      'punctuation',
    ]);
    expect(typeAt(-1)).toBeUndefined();
    expect(typeAt(text.length)).toBeUndefined();
    expect(tokenTypeLookup([])(0)).toBeUndefined();
  });
});

describe('decorations', () => {
  it('draws each token in the class React’s theme gives its type, and plain text in none', () => {
    const text = 'a { color: red; } /* note */\n';
    expect(drawn(state(text, 'css')).map(([from, to, tokenClass]) => [text.slice(from, to), tokenClass])).toEqual([
      ['a', 'qt-code-token-selector'],
      ['{', 'qt-code-token-punctuation'],
      ['color', 'qt-code-token-property'],
      [':', 'qt-code-token-punctuation'],
      [';', 'qt-code-token-punctuation'],
      ['}', 'qt-code-token-punctuation'],
      ['/* note */', 'qt-code-token-comment'],
    ]);
    const json = '{"a": 1, "b": true, "c": null, "d": "x"}';
    expect(drawn(state(json, 'json')).map(([from, to, tokenClass]) => [json.slice(from, to), tokenClass])).toEqual([
      ['{', 'qt-code-token-punctuation'],
      ['"a"', 'qt-code-token-property'],
      [':', 'qt-code-token-punctuation'],
      ['1', 'qt-code-token-number'],
      [',', 'qt-code-token-punctuation'],
      ['"b"', 'qt-code-token-property'],
      [':', 'qt-code-token-punctuation'],
      ['true', 'qt-code-token-keyword'],
      [',', 'qt-code-token-punctuation'],
      ['"c"', 'qt-code-token-property'],
      [':', 'qt-code-token-punctuation'],
      ['null', 'qt-code-token-keyword'],
      [',', 'qt-code-token-punctuation'],
      ['"d"', 'qt-code-token-property'],
      [':', 'qt-code-token-punctuation'],
      ['"x"', 'qt-code-token-string'],
      ['}', 'qt-code-token-punctuation'],
    ]);
  });

  it('uses only the shared token classes', () => {
    const piece = (type: string | undefined): CodePiece => ({ from: 0, to: 1, type });
    for (const [type, tokenClass] of Object.entries(CODE_TOKEN_CLASSES)) expect(classOfPiece(piece(type))).toBe(tokenClass);
    expect(classOfPiece(piece(undefined))).toBeUndefined();
    expect(classOfPiece(piece('nonesuch'))).toBeUndefined();
    // A type that is a property of every object is still no class.
    expect(classOfPiece(piece('constructor'))).toBeUndefined();
    expect(classOfPiece(piece('toString'))).toBeUndefined();
  });

  it('draws nothing for an empty document', () => {
    expect(drawn(state('', 'css'))).toEqual([]);
    const doc = createCodeDocument('', 'css');
    expect(decorationsOf(doc, []).find()).toEqual([]);
  });

  it('highlighting never touches the text', () => {
    const text = 'a {\r\tcolor: red;\n}\n';
    const s = state(text, 'css');
    expect(codeText(s.doc)).toBe(text);
    expect(codeText(s.apply(s.tr.insertText('x', 1)).doc)).toBe('x' + text);
  });

  it('a change that is not to the text leaves the decorations as they are', () => {
    const s = state('a {}\n', 'css');
    const before = highlightKey.getState(s);
    expect(highlightKey.getState(s.apply(s.tr.setMeta('x', 1)))).toBe(before);
  });

  it.each([
    ['typing in a token', 'a { color: red; }\n', 'css', [{ from: 5, to: 5, insert: 'x' }]],
    ['opening a comment turns the rest into one', 'a { color: red; }\nb { color: blue; }\n', 'css', [{ from: 0, to: 0, insert: '/*' }]],
    ['closing it turns the rest back', '/* a { color: red; }\nb { color: blue; }\n', 'css', [{ from: 6, to: 6, insert: '*/' }]],
    ['deleting everything', 'a { color: red; }\n', 'css', [{ from: 0, to: 18, insert: '' }]],
    ['replacing everything with the same text', 'a { color: red; }\n', 'css', [{ from: 0, to: 18, insert: 'a { color: red; }\n' }]],
    ['replacing a token with one as long', '{"a": 1, "b": 2}', 'json', [{ from: 6, to: 7, insert: '7' }]],
    ['deleting one of two like tokens', '{"a": 1, "a": 1, "a": 1}', 'json', [{ from: 8, to: 16, insert: '' }]],
    ['several edits in one step', 'a {\n  color: red;\n  top: 0;\n}\n', 'css', [{ from: 20, to: 20, insert: '  ' }, { from: 4, to: 4, insert: '  ' }]],
    ['an unterminated string', '{"a": "b", "c": 1}', 'json', [{ from: 8, to: 9, insert: '' }]],
    ['typing at the very end', 'a {}', 'css', [{ from: 4, to: 4, insert: '\nb { top: 0 }' }]],
    ['typing into an empty file', '', 'json', [{ from: 0, to: 0, insert: '{"a": [true]}' }]],
  ] as const)('after %s the decorations are the ones a fresh highlight draws', (_name, text, language, edits) => {
    const s = state(text, language);
    const next = s.apply(applyTextEdits(s.tr, edits));
    expect(drawn(next)).toEqual(expected(codeText(next.doc), language));
    expect(highlightKey.getState(next)?.pieces).toEqual(tokenizeToPieces(codeText(next.doc), language));
  });

  it.each([
    ['css', 'a {\n\tcolor: red;\n}\n/* note */\n@media (min-width: 1px) { b { content: "{"; } }\n', 11],
    ['json', '{\n  "a": [1, true, null, "x"],\n  "b": {"c": -1.5e3}\n}\n', 29],
  ])('stays so through a long run of edits (%s)', (language, text, seed) => {
    const next = random(seed);
    const inserts = ['{', '}', '"', '/*', '*/', '\n', '\t', ' ', ':', ';', 'a', '1', ',', '[', ']', '\r', 'color: red;', '"k": '];
    let s = state(text, language);
    for (let step = 0; step < 400; step++) {
      const length = codeText(s.doc).length;
      const from = Math.floor(next() * (length + 1));
      const to = next() < 0.4 ? Math.min(length, from + Math.floor(next() * 6)) : from;
      const insert = next() < 0.25 ? '' : inserts[Math.floor(next() * inserts.length)];
      const before = codeText(s.doc);
      let tr: Transaction = applyTextEdits(s.tr, [{ from, to, insert }]);
      // Now and then a second edit in the same step, before the first.
      if (next() < 0.2 && from > 0) tr = applyTextEdits(tr, [{ from: 0, to: Math.min(1, from), insert: ' ' }]);
      s = s.apply(tr);
      const after = codeText(s.doc);
      if (tr.steps.length === 1) expect(after).toBe(before.slice(0, from) + insert + before.slice(to));
      expect(drawn(s), `step ${step}: ${JSON.stringify(after)}`).toEqual(expected(after, language));
    }
  });
});
