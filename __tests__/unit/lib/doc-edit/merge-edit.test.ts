/**
 * `mergeDocumentEdit` (#869): an edit made from an older revision is put onto
 * the document as it stands, or refused; it never drops either side's lines.
 */
import { mergeDocumentEdit } from '@/lib/doc-edit/merge-edit';

const BASE = '# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n';
const merged = (base: string, edited: string, current: string) => {
  const result = mergeDocumentEdit(base, edited, current);
  return result.ok ? result.content : result.reason;
};

describe('mergeDocumentEdit', () => {
  it('keeps both edits when they change different lines', () => {
    expect(merged(
      BASE,
      BASE.replace('First', 'Opening'),
      BASE.replace('Third paragraph.', 'Third paragraph.\n\nA fourth, from the user.'),
    )).toBe('# Plan\n\nOpening paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nA fourth, from the user.\n');
  });

  it('keeps both edits to neighboring lines', () => {
    expect(merged('- [ ] tea\n- [ ] coal\n', '- [ ] tea\n- [x] coal\n', '- [x] tea\n- [ ] coal\n')).toBe('- [x] tea\n- [x] coal\n');
  });

  it('refuses two different changes to one line', () => {
    expect(merged(BASE, BASE.replace('Second', 'Middle'), BASE.replace('Second', 'Other'))).toBe('overlap');
  });

  it('refuses an edit to a paragraph the other side deleted', () => {
    expect(merged(BASE, BASE.replace('Second', 'Middle'), BASE.replace('Second paragraph.\n\n', ''))).toBe('overlap');
  });

  it('refuses two insertions at the same place', () => {
    expect(merged('a\nb\nc\n', 'a\nX\nb\nc\n', 'a\nY\nb\nc\n')).toBe('overlap');
  });

  it('refuses an insertion beside lines the other side replaced', () => {
    expect(merged('a\nb\nc\n', 'a\nb\nX\nc\n', 'a\nB\nc\n')).toBe('overlap');
  });

  it('makes a change both sides made once', () => {
    expect(merged(
      BASE,
      BASE.replace('Second', 'Middle').replace('Third', 'Last'),
      BASE.replace('Second', 'Middle').replace('First', 'Opening'),
    )).toBe(BASE.replace('First', 'Opening').replace('Second', 'Middle').replace('Third', 'Last'));
  });

  describe('two additions at the end', () => {
    it.each([
      ['a last newline', 'a\n', 'a\nedit\n', 'a\nuser\n', 'a\nuser\nedit\n'],
      ['no last newline', 'a', 'a\nedit', 'a\nuser', 'a\nuser\nedit'],
      ['the user left the last line open', 'a\n', 'a\nedit', 'a\nuser', 'a\nuser\nedit'],
      ['CRLF, the last line left open', 'a\r\n', 'a\r\nedit\r\n', 'a\r\nuser', 'a\r\nuser\r\nedit\r\n'],
      ['an empty document', '', 'edit\n', 'user\n', 'user\nedit\n'],
    ])('puts the current text first (%s)', (_name, base, edited, current, expected) => {
      expect(merged(base, edited, current)).toBe(expected);
    });

    it('does not put front matter after the text of a document that was empty', () => {
      expect(merged('', '---\nstatus: draft\n---\n', 'user\n')).toBe('overlap');
    });

    it('refuses to go on with a last line the other side has written after', () => {
      expect(merged('a\nb', 'a\nb, and more', 'a\nb\nuser')).toBe('overlap');
    });
  });

  it('keeps CRLF endings and a missing last newline', () => {
    expect(merged('a\r\nb\r\nc\r\nd', 'A\r\nb\r\nc\r\nd', 'a\r\nb\r\nc\r\nD')).toBe('A\r\nb\r\nc\r\nD');
  });

  it('answers the other text when only one side changed', () => {
    expect(merged(BASE, 'edited', BASE)).toBe('edited');
    expect(merged(BASE, BASE, 'current')).toBe('current');
    expect(merged(BASE, 'same', 'same')).toBe('same');
  });

  it('refuses documents too large, or too different, to compare', () => {
    const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i}`);
    const long = lines(6000, 'line');
    expect(merged(long.join('\n'), ['x', ...long.slice(1)].join('\n'), [...long.slice(0, -1), 'y'].join('\n'))).toBe('too-large');
    const base = lines(1500, 'line').join('\n');
    expect(merged(base, base.replace('line 3\n', 'line three\n'), lines(1500, 'rewritten').join('\n'))).toBe('too-large');
  });
});
