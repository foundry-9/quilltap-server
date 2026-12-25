import { describe, expect, it } from 'vitest';

import { highlightSource, type ColouredPiece } from './highlight-source';

const drawn = (lines: ColouredPiece[][]) => lines.map((line) => line.map((piece) => [piece.text, piece.className]));
const classOf = (lines: ColouredPiece[][], text: string) => lines.flat().find((piece) => piece.text === text)?.className;

describe('highlightSource', () => {
  it('gives JSON the theme’s token classes, a line at a time', () => {
    expect(drawn(highlightSource('{\n  "cogs": 3\n}', 'json'))).toEqual([
      [['{', 'qt-code-token-punctuation']],
      [
        ['  ', undefined],
        ['"cogs"', 'qt-code-token-property'],
        [':', 'qt-code-token-punctuation'],
        [' ', undefined],
        ['3', 'qt-code-token-number'],
      ],
      [['}', 'qt-code-token-punctuation']],
    ]);
  });

  it('colours the kinds only a programming language has', () => {
    const lines = highlightSource('class Engine {}\nconst name = `cogs ${wind(2)}`; // ticking', 'typescript');
    expect(classOf(lines, 'class')).toBe('qt-code-token-keyword');
    expect(classOf(lines, 'Engine')).toBe('qt-code-token-function');
    expect(classOf(lines, '// ticking')).toBe('qt-code-token-comment');
    // Inside a template string, a token of its own kind keeps its own class.
    expect(classOf(lines, 'cogs ')).toBe('qt-code-token-string');
    expect(classOf(lines, 'wind')).toBe('qt-code-token-function');
    expect(classOf(lines, '2')).toBe('qt-code-token-number');
    expect(classOf(highlightSource('a = :brass', 'ruby'), ':brass')).toBe('qt-code-token-property');
  });

  it('keeps the class of a token that runs over several lines', () => {
    expect(drawn(highlightSource('/* one\ntwo */', 'css'))).toEqual([[['/* one', 'qt-code-token-comment']], [['two */', 'qt-code-token-comment']]]);
  });

  it('leaves a language with no grammar plain', () => {
    expect(drawn(highlightSource('one\n\ntwo', 'nonesuch'))).toEqual([[['one', undefined]], [], [['two', undefined]]]);
  });
});
