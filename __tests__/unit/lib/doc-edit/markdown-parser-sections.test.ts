/**
 * Replacing the text under a heading leaves every other line of the file as it
 * was: the new text is put on lines of its own, and only a heading a reader
 * would see is taken for one.
 */
import {
  findHeadingSection, parseHeadingTree, readHeadingContent, replaceHeadingContent,
} from '@/lib/doc-edit/markdown-parser';

const headingsOf = (content: string) => parseHeadingTree(content).map(({ text }) => text);

describe.each([['Unix', '\n'], ['Windows', '\r\n']])('a section replaced in a file with %s line ends', (_what, lineEnd) => {
  const inFile = (...lines: string[]) => lines.join(lineEnd);
  const replace = (content: string, heading: string, text: string, preserveSubheadings?: boolean) =>
    replaceHeadingContent(content, findHeadingSection(content, heading), text, preserveSubheadings);

  const content = inFile('# Quay', 'The tide is out.', '## Boats', 'Four.', '# Lamps', 'Lit.', '');

  it('leaves the next heading a heading when the new text has no final line end', () => {
    const kept = replace(content, 'Quay', 'The tide is in.\nAt last.');
    expect(kept).toBe(inFile('# Quay', 'The tide is in.', 'At last.', '## Boats', 'Four.', '# Lamps', 'Lit.', ''));
    expect(headingsOf(kept)).toEqual(['Quay', 'Boats', 'Lamps']);

    const whole = replace(content, 'Quay', 'The tide is in.', false);
    expect(whole).toBe(inFile('# Quay', 'The tide is in.', '# Lamps', 'Lit.', ''));
    expect(headingsOf(whole)).toEqual(['Quay', 'Lamps']);
  });

  it('adds nothing to new text that ends its last line', () => {
    expect(replace(content, 'Boats', `Five.${lineEnd}`)).toBe(content.replace('Four.', 'Five.'));
    expect(replace(content, 'Boats', `Five.${lineEnd}${lineEnd}`)).toBe(content.replace('Four.', `Five.${lineEnd}`));
  });

  it('puts the text under a heading that is the last line of the file', () => {
    const last = inFile('# Quay', 'The tide is out.', '# Lamps');
    for (const preserve of [true, false]) {
      expect(replace(last, 'Lamps', 'Lit.', preserve)).toBe(inFile('# Quay', 'The tide is out.', '# Lamps', 'Lit.'));
      expect(replace(last, 'Lamps', '', preserve)).toBe(last);
    }
    expect(readHeadingContent(last, findHeadingSection(last, 'Lamps'))).toBe('');
  });

  it('adds no line end after the last section, where nothing follows', () => {
    expect(replace(content, 'Lamps', 'Out.')).toBe(inFile('# Quay', 'The tide is out.', '## Boats', 'Four.', '# Lamps', 'Out.'));
  });

  it('is cleared by empty text', () => {
    expect(replace(content, 'Boats', '')).toBe(inFile('# Quay', 'The tide is out.', '## Boats', '# Lamps', 'Lit.', ''));
    expect(replace(content, 'Quay', '', false)).toBe(inFile('# Quay', '# Lamps', 'Lit.', ''));
  });

  it('fills a section that had no text', () => {
    expect(replace(inFile('# Quay', '# Lamps', ''), 'Quay', 'The tide is in.'))
      .toBe(inFile('# Quay', 'The tide is in.', '# Lamps', ''));
  });
});

it('a file that is one heading and nothing else takes text under it', () => {
  expect(replaceHeadingContent('# Quay', findHeadingSection('# Quay', 'Quay'), 'The tide is in.')).toBe('# Quay\nThe tide is in.');
});

describe.each([['Unix', '\n'], ['Windows', '\r\n']])('front matter in a file with %s line ends', (_what, lineEnd) => {
  const inFile = (...lines: string[]) => lines.join(lineEnd);

  it.each([
    ['that can be read', 'title: Quay'],
    ['that cannot be read', 'title: Quay: a tale'],
  ])('%s has no headings, and those after it are found where they are', (_which, property) => {
    const content = inFile('---', '# Notes', property, '---', '# Notes', 'The tide is out.', '');
    const [heading, ...others] = parseHeadingTree(content);
    expect(others).toEqual([]);
    expect(heading).toMatchObject({ text: 'Notes', line: 4 });
    expect(content.slice(heading.offset, heading.contentEnd)).toBe(inFile('# Notes', 'The tide is out.', ''));
    expect(replaceHeadingContent(content, heading, 'In.\n'))
      .toBe(inFile('---', '# Notes', property, '---', '# Notes', 'In.', ''));
  });
});

it('a comment in a block that is the whole file is no heading', () => {
  expect(headingsOf('---\n# Notes\ntitle: Quay\n---')).toEqual([]);
});

it('a rule at the top of a file, with no second one, hides no heading', () => {
  expect(headingsOf('---\n\n# Quay\n\nThe tide is out.\n')).toEqual(['Quay']);
});

describe('a code fence', () => {
  it.each([
    ['a shorter fence', '````', ['```', '# not one', '```', '# nor this']],
    ['a shorter fence of tildes', '~~~~', ['~~~', '# not one', '~~~', '# nor this']],
    ['the other kind of fence', '```', ['~~~~', '# not one', '~~~~', '# nor this']],
    ['a fence with a language', '```', ['```js', '# not one']],
  ])('is not ended by %s', (_what, fence, inside) => {
    expect(headingsOf(['# Quay', fence, ...inside, fence, '# Lamps', ''].join('\n'))).toEqual(['Quay', 'Lamps']);
  });

  it.each([
    ['as long', '```', '```'],
    ['longer', '```', '`````'],
    ['followed by spaces', '~~~', '~~~  '],
    ['with a Windows line end', '```js\r', '```\r'],
    ['opened with a language', '```md', '```'],
  ])('is ended by a fence of its kind that is %s', (_what, open, close) => {
    expect(headingsOf(['# Quay', open, '# not one', close, '# Lamps', ''].join('\n'))).toEqual(['Quay', 'Lamps']);
  });

  it('is not opened by a code span written with three backticks', () => {
    expect(headingsOf('```tide``` is a word.\n# Quay\n')).toEqual(['Quay']);
  });

  it('that never ends runs to the end of the file', () => {
    expect(headingsOf('# Quay\n```\n# not one\n')).toEqual(['Quay']);
  });
});

describe.each([['Unix', '\n'], ['Windows', '\r\n']])('a byte order mark in a file with %s line ends', (_what, lineEnd) => {
  const inFile = (...lines: string[]) => `\uFEFF${lines.join(lineEnd)}`;

  it('hides no heading on the first line, and stays when the section is replaced', () => {
    const content = inFile('# Quay', 'The tide is out.', '# Lamps', '');
    expect(headingsOf(content)).toEqual(['Quay', 'Lamps']);

    const quay = findHeadingSection(content, 'Quay');
    expect(quay).toMatchObject({ level: 1, line: 0, offset: 0 });
    expect(readHeadingContent(content, quay)).toBe(`The tide is out.${lineEnd}`);
    expect(replaceHeadingContent(content, quay, 'The tide is in.')).toBe(inFile('# Quay', 'The tide is in.', '# Lamps', ''));
  });

  it('ends the section of no heading it does not belong to', () => {
    const content = inFile('## Quay', 'The tide is out.', '### Boats', 'Four.', '## Lamps', '');
    const [quay, boats] = parseHeadingTree(content);
    expect([quay.text, boats.text]).toEqual(['Quay', 'Boats']);
    expect(content.slice(quay.contentStart, quay.contentEnd)).toBe(['The tide is out.', '### Boats', 'Four.', ''].join(lineEnd));
  });

  it('hides no code fence on the first line', () => {
    const content = inFile('```', '# not one', '```', '# Lamps', 'Lit.', '');
    expect(headingsOf(content)).toEqual(['Lamps']);
    expect(replaceHeadingContent(content, findHeadingSection(content, 'Lamps'), 'Out.\n'))
      .toBe(inFile('```', '# not one', '```', '# Lamps', 'Out.', ''));
  });

  it('is no part of a line further down', () => {
    expect(headingsOf(['# Quay', '\uFEFF# Lamps', ''].join(lineEnd))).toEqual(['Quay']);
  });
});

describe.each([['Unix', '\n'], ['Windows', '\r\n']])('a heading asked for by name that stands inside the first block, with %s line ends', (_what, lineEnd) => {
  const inFile = (...lines: string[]) => lines.join(lineEnd);
  const advice = 'put another line above the first `---` line';

  it('is refused, not answered with a later section of the same name, when the block cannot be read', () => {
    const content = inFile('---', '# Quay', 'It rained all night.', '---', '# Quay', 'The tide is out.', '');
    for (const level of [undefined, 1]) {
      const find = () => findHeadingSection(content, ' quay ', level);
      expect(find).toThrow('inside the block that is read as front matter');
      expect(find).toThrow('It holds text or a list where `name: value` lines belong (line 2)');
      expect(find).toThrow(advice);
    }
  });

  it.each([
    ['prose', ['# Quay', 'It rained all night.']],
    ['a YAML error', ['# Quay', 'title: Quay: a tale']],
    ['nothing but headings', ['# Quay', '## Boats']],
    ['a `Name: value` line', ['# Quay', 'Harbourmaster: Tobias']],
  ])('is said to be there when it is nowhere else and the block holds %s', (_which, block) => {
    const find = () => findHeadingSection(inFile('---', ...block, '---', '# Lamps', 'Lit.', ''), 'Quay');
    expect(find).toThrow('inside the block that is read as front matter');
    expect(find).toThrow(advice);
  });

  it('is said to be there when the later one has another level', () => {
    const content = inFile('---', '# Quay', 'Harbourmaster: Tobias', '---', '## Quay', 'The tide is out.', '');
    expect(() => findHeadingSection(content, 'Quay', 1)).toThrow('inside the block that is read as front matter');
    expect(findHeadingSection(content, 'Quay', 2)).toMatchObject({ line: 4 });
  });

  it('leaves a later section to be found by the level it alone has', () => {
    const content = inFile('---', '# Quay', 'It rained all night.', '---', '## Quay', 'The tide is out.', '');
    expect(findHeadingSection(content, 'Quay', 2)).toMatchObject({ line: 4, level: 2 });
  });

  it('is not looked for in a comment of front matter that can be read, when a later heading matches', () => {
    const content = inFile('---', '# Quay', 'title: The Quay', '---', '# Quay', 'The tide is out.', '');
    expect(findHeadingSection(content, 'Quay')).toMatchObject({ line: 4 });
  });

  it('is not said to be there when the line is another one, or is in a code fence', () => {
    const content = inFile('---', '# Boats', '```', '# Quay', '```', 'It rained.', '---', '# Quay', 'Out.', '');
    expect(findHeadingSection(content, 'Quay')).toMatchObject({ line: 7 });
    expect(() => findHeadingSection(content, 'Lamps')).toThrow(/not found\. Available headings:\n- Level 1: "Quay"$/);
  });
});
