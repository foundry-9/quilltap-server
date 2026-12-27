/**
 * Frontmatter in a file saved on Windows (`\r\n` line ends, a byte order mark)
 * is frontmatter: the policy, the reader and the writer of it agree. When only
 * the policy knew, an update put a second block in front of the file's own and
 * `embed: false` became body text, which opened the file to search.
 */
import {
  findHeadingSection, parseFrontmatter, parseHeadingTree, readHeadingContent, replaceHeadingContent, updateFrontmatterInContent,
} from '@/lib/doc-edit/markdown-parser';
import { policyFor } from '@/lib/doc-edit/document-policy';
import { parseLetter } from '@/lib/post-office/mailbox';
import { parseSubpromptContent } from '@/lib/subprompts/subprompts';

const unix = '---\nembed: false\ntitle: Quay\n---\nThe tide is out.\nAnd in.\n';
const windows = unix.replace(/\n/g, '\r\n');
const mark = '\uFEFF';

describe.each([
  ['Unix line ends', unix, '\n', ''],
  ['Windows line ends', windows, '\r\n', ''],
  ['a byte order mark', mark + unix, '\n', mark],
  ['Windows line ends and a byte order mark', mark + windows, '\r\n', mark],
])('a file with %s', (_what, content, lineEnd, start) => {
  const body = ['The tide is out.', 'And in.', ''].join(lineEnd);

  it('has its frontmatter read, and its body found in the text as given', () => {
    const { data, bodyStartOffset, bodyStartLine } = parseFrontmatter(content);
    expect(data).toEqual({ embed: false, title: 'Quay' });
    expect(content.slice(bodyStartOffset)).toBe(body);
    expect(bodyStartLine).toBe(4);
    expect(policyFor('w.md', 'markdown', content)).toMatchObject({ embed: false, characterRead: true });
  });

  it('keeps one block, its other keys, its line ends and its first character through an update', () => {
    const updated = updateFrontmatterInContent(content, { tags: 'x' });
    expect(updated).toBe(start + ['---', 'embed: false', 'title: Quay', 'tags: x', '---', body].join(lineEnd));
    expect(policyFor('w.md', 'markdown', updated).embed).toBe(false);
  });

  it('gets a first block at the very start when it had none', () => {
    const plain = start + body;
    expect(updateFrontmatterInContent(plain, { tags: 'x' })).toBe(start + ['---', 'tags: x', '---', body].join(lineEnd));
  });
});

describe.each([['Unix', '\n'], ['Windows', '\r\n']])('the headings of a file with %s line ends', (_what, lineEnd) => {
  const inFile = (...lines: string[]) => lines.join(lineEnd);
  const content = inFile('# Quay', 'The tide is out.', '```', '# not one', '```', '## Boats', 'Four.', '# Lamps', 'Lit.', '');

  it('are found, and what is under them is read', () => {
    expect(parseHeadingTree(content).map(({ text, level }) => [text, level])).toEqual([['Quay', 1], ['Boats', 2], ['Lamps', 1]]);
    expect(readHeadingContent(content, findHeadingSection(content, 'Boats'))).toBe(inFile('Four.', ''));
  });

  it('are kept, with the line ends, when what is under one is replaced', () => {
    const rest = inFile('## Boats', 'Four.', '# Lamps', 'Lit.', '');
    expect(replaceHeadingContent(content, findHeadingSection(content, 'Quay'), 'The tide is in.\nAt last.\n'))
      .toBe(inFile('# Quay', 'The tide is in.', 'At last.', rest));
    expect(replaceHeadingContent(content, findHeadingSection(content, 'Quay'), 'Gone.\n', false))
      .toBe(inFile('# Quay', 'Gone.', '# Lamps', 'Lit.', ''));
  });
});

it('a rule in the middle of a line, or an unclosed block, is still no frontmatter', () => {
  expect(parseFrontmatter('--- \r\nembed: false\r\n---\r\n').data).toBeNull();
  expect(parseFrontmatter('---\r\nembed: false\r\n').data).toBeNull();
});

it('the blank line after a block with Windows line ends is no part of a letter or a subprompt', () => {
  const file = '---\r\ntitle: Quay\r\n---\r\n\r\nThe tide is out.';
  expect(parseLetter(file).body).toBe('The tide is out.');
  expect(parseSubpromptContent('quay', file, '2026-01-01T00:00:00.000Z')).toMatchObject({ title: 'Quay', content: 'The tide is out.' });
});
