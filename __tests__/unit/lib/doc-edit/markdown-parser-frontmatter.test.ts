/**
 * Front matter that is there and cannot be read is not "no front matter". The
 * updater used to merge over nothing and still cut the old block off, so one
 * typing error in the YAML cost a document every property it had.
 */
import {
  FrontmatterUnreadableError, parseFrontmatter, readFrontmatter, updateFrontmatterInContent,
} from '@/lib/doc-edit/markdown-parser';

const BODY = 'The kettle is on.\n';

const UNREADABLE: Array<[string, string, number | null]> = [
  ['one YAML error', `---\nowner: Tobias\ntitle: The Inn: a tale\n---\n${BODY}`, 3],
  ['a duplicate key', `---\ntitle: One\ntitle: Two\n---\n${BODY}`, 3],
  ['prose between two rules', `---\nIt rained all night.\n---\n${BODY}`, 2],
  ['a list where properties belong', `---\n- rope\n- lamp\n---\n${BODY}`, 2],
  ['an alias to nothing', `---\ntitle: *missing\n---\n${BODY}`, null],
];
const UNCLOSED: [string, string] = ['a block that never ends', `---\ntitle: The Inn\n\n${BODY}`];

const windows = (text: string) => text.replace(/\n/g, '\r\n');

describe('the updater', () => {
  const refused: Array<[string, string]> = [...UNREADABLE.map(([what, text]): [string, string] => [what, text]), UNCLOSED];

  describe.each(refused)('with %s', (_what, content) => {
    it.each([['merging', false], ['replacing all', true]])('refuses when %s', (_how, replaceAll) => {
      for (const text of [content, windows(content), `\uFEFF${content}`]) {
        expect(() => updateFrontmatterInContent(text, { status: 'done' }, replaceAll))
          .toThrow(expect.objectContaining({ name: 'FrontmatterUnreadableError', message: expect.stringContaining('Nothing was changed') }));
      }
    });
  });

  it('says what is wrong and where, and quotes nothing of the file', () => {
    let caught: unknown;
    try {
      updateFrontmatterInContent(UNREADABLE[0][1], { status: 'done' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FrontmatterUnreadableError);
    const { line, message, problem } = caught as FrontmatterUnreadableError;
    expect(line).toBe(3);
    expect(message).toContain(problem);
    expect(message).toContain('(line 3)');
    expect(message).not.toMatch(/The Inn|Tobias|\n|column/);
  });

  it('still updates what it can read, and still makes the first block of a file with none', () => {
    expect(updateFrontmatterInContent(`---\ntitle: Inn\n---\n${BODY}`, { status: 'done' })).toBe(`---\ntitle: Inn\nstatus: done\n---\n${BODY}`);
    expect(updateFrontmatterInContent(`---\ntitle: Inn\n---\n${BODY}`, { status: 'done' }, true)).toBe(`---\nstatus: done\n---\n${BODY}`);
    expect(updateFrontmatterInContent(BODY, { status: 'done' })).toBe(`---\nstatus: done\n---\n${BODY}`);
    expect(updateFrontmatterInContent('', { status: 'done' })).toBe('---\nstatus: done\n---\n');
  });

  it.each([['an empty block', '---\n---\n'], ['a blank one', '---\n\n---\n'], ['only a comment', '---\n# later\n---\n']])(
    'takes %s for a block with no properties', (_what, block) => {
      expect(updateFrontmatterInContent(block + BODY, { status: 'done' })).toBe(`---\nstatus: done\n---\n${BODY}`);
    });
});

describe('readFrontmatter', () => {
  it.each(UNREADABLE)('says that %s cannot be read, and where the body starts', (_what, content, line) => {
    for (const text of [content, windows(content)]) {
      const read = readFrontmatter(text);
      expect(read).toMatchObject({ kind: 'unreadable', line, problem: expect.stringMatching(/\S/) });
      if (read.kind !== 'unreadable') throw new Error('unreachable');
      expect(text.slice(read.bodyStartOffset)).toBe(text === content ? BODY : windows(BODY));
      expect(text.split('\n').slice(read.bodyStartLine).join('\n')).toBe(text.slice(read.bodyStartOffset));
    }
  });

  it('tells a block that never ends from no block', () => {
    expect(readFrontmatter(UNCLOSED[1])).toEqual({ kind: 'unclosed' });
    expect(readFrontmatter('---\n')).toEqual({ kind: 'unclosed' });
    for (const text of ['', BODY, '---', '--- \ntitle: Inn\n---\n']) expect(readFrontmatter(text)).toEqual({ kind: 'none' });
  });

  it('gives the properties of a block it can read', () => {
    expect(readFrontmatter(`---\ntitle: Inn\n---\n${BODY}`)).toEqual({ kind: 'block', data: { title: 'Inn' }, bodyStartLine: 3, bodyStartOffset: 19 });
    expect(readFrontmatter('---\n---\n')).toMatchObject({ kind: 'block', data: {} });
  });
});

describe('parseFrontmatter, for the readers that have not moved yet', () => {
  it('answers as it did', () => {
    expect(parseFrontmatter(BODY)).toEqual({ data: null, bodyStartLine: 0, bodyStartOffset: 0 });
    expect(parseFrontmatter(UNCLOSED[1])).toEqual({ data: null, bodyStartLine: 0, bodyStartOffset: 0 });
    const [, content] = UNREADABLE[0];
    const parsed = parseFrontmatter(content);
    expect(parsed.data).toBeNull();
    expect(content.slice(parsed.bodyStartOffset)).toBe(BODY);
  });
});
