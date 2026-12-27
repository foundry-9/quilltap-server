/**
 * A document is rewritten by kind: prose as prose, YAML front matter and JSON
 * by value. A key is never renamed, an id is never rewritten, and a rewrite
 * never leaves a file that no longer parses.
 */

import YAML from 'yaml';
import { documentTextKind, rewriteDocumentText } from '@/lib/search-replace/structured-text';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

const rename = createTextMatcher('Old Town', 'New Town');

function ok(result: ReturnType<typeof rewriteDocumentText>) {
  if (!result.ok) throw new Error('expected the rewrite to succeed');
  return result;
}

describe('documentTextKind', () => {
  it('goes by the file name', () => {
    expect(documentTextKind('Lore/Harbour.MD')).toBe('markdown');
    expect(documentTextKind('a/b.markdown')).toBe('markdown');
    expect(documentTextKind('Inventory/lamp.json')).toBe('json');
    expect(documentTextKind('log.jsonl')).toBe('json-lines');
    expect(documentTextKind('log.ndjson')).toBe('json-lines');
    expect(documentTextKind('notes.txt')).toBe('text');
  });
});

describe('rewriteDocumentText: plain text and Markdown bodies', () => {
  it('replaces in a text file', () => {
    const result = ok(rewriteDocumentText('notes.txt', 'Old Town at dusk. Old Town at dawn.', rename, 1));
    expect(result.text).toBe('New Town at dusk. New Town at dawn.');
    expect(result.count).toBe(2);
    expect(result.excerpts).toHaveLength(1);
  });

  it('hands back the very same text when nothing matches', () => {
    const text = '---\nname: Harbour\n---\nNothing here.\n';
    const result = ok(rewriteDocumentText('Atlas/Harbour.md', text, rename));
    expect(result.count).toBe(0);
    expect(result.text).toBe(text);
  });

  it('replaces in a Markdown file with no front matter', () => {
    const result = ok(rewriteDocumentText('a.md', '# Old Town\n\nOld Town is quiet.', rename));
    expect(result.text).toBe('# New Town\n\nNew Town is quiet.');
  });
});

describe('rewriteDocumentText: front matter', () => {
  it('rewrites values and the body, and leaves keys alone', () => {
    const text = '---\nname: Old Town\naliases:\n  - the Old Town quarter\n---\nOld Town sits by the river.\n';
    const result = ok(rewriteDocumentText('Atlas/Old Town.md', text, rename));
    expect(result.count).toBe(3);
    const [, yaml, body] = result.text.split('---\n');
    expect(YAML.parse(yaml)).toEqual({ name: 'New Town', aliases: ['the New Town quarter'] });
    expect(body).toBe('New Town sits by the river.\n');
  });

  it('never renames a key', () => {
    const matcher = createTextMatcher('title', 'heading');
    const text = '---\ntitle: The title deed\n---\nBody.\n';
    const result = ok(rewriteDocumentText('a.md', text, matcher));
    expect(result.count).toBe(1);
    expect(YAML.parse(result.text.split('---\n')[1])).toEqual({ title: 'The heading deed' });
  });

  it('keeps the YAML valid when the replacement would break a plain scalar', () => {
    const matcher = createTextMatcher('Bob', 'Bob: the "Builder" #1');
    const text = '---\nname: Bob\n---\nBob waves.\n';
    const result = ok(rewriteDocumentText('a.md', text, matcher));
    expect(YAML.parse(result.text.split('---\n')[1])).toEqual({ name: 'Bob: the "Builder" #1' });
    expect(result.text.endsWith('Bob: the "Builder" #1 waves.\n')).toBe(true);
  });

  it('leaves a UUID value alone even when the term is inside it', () => {
    const matcher = createTextMatcher('face', 'mask');
    const id = '1234abcd-face-4bcd-8abc-1234567890ab';
    const text = `---\nid: ${id}\nname: a face in the crowd\n---\nBody.\n`;
    const result = ok(rewriteDocumentText('a.md', text, matcher));
    expect(result.count).toBe(1);
    expect(YAML.parse(result.text.split('---\n')[1])).toEqual({ id, name: 'a mask in the crowd' });
  });

  it('keeps comments in the block', () => {
    const text = '---\n# who this is\nname: Old Town\n---\nBody.\n';
    const result = ok(rewriteDocumentText('a.md', text, rename));
    expect(result.text).toContain('# who this is');
    expect(result.text).toContain('name: New Town');
  });

  it('keeps the layout of the lines it does not touch', () => {
    const long = 'a '.repeat(60).trim();
    const text = `---\nname: Old Town\ntags: [harbour, Old Town]\nblurb: ${long}\n---\nBody.\n`;
    const result = ok(rewriteDocumentText('a.md', text, rename));
    expect(result.text).toBe(`---\nname: New Town\ntags: [harbour, New Town]\nblurb: ${long}\n---\nBody.\n`);
  });

  it('keeps a padded flow list padded', () => {
    const result = ok(rewriteDocumentText('a.md', '---\ntags: [ harbour, Old Town ]\n---\n', rename));
    expect(result.text).toBe('---\ntags: [ harbour, New Town ]\n---\n');
  });

  it('leaves the block byte for byte when only the body matches', () => {
    const block = '---\nname:   "Harbour"\ntags: [a,  b]\n---\n';
    const result = ok(rewriteDocumentText('a.md', `${block}Old Town.\n`, rename));
    expect(result.text).toBe(`${block}New Town.\n`);
  });

  it.each([
    ['Windows line ends', '', '\r\n'],
    ['a byte order mark', '\uFEFF', '\n'],
    ['Windows line ends and a byte order mark', '\uFEFF', '\r\n'],
  ])('rewrites the block of a file with %s, and keeps them', (_what, mark, lineEnd) => {
    const file = (...lines: string[]) => mark + lines.join(lineEnd);
    const text = file('---', 'name: Old Town', '# kept', 'types: [Old Town]', '---', 'Old Town sleeps.', '');
    const result = ok(rewriteDocumentText('a.md', text, rename));
    expect(result).toMatchObject({ count: 2, frontMatterSkipped: false });
    expect(result.text).toBe(file('---', 'name: New Town', '# kept', 'types: [Old Town]', '---', 'New Town sleeps.', ''));
    const bodyOnly = file('---', 'name:   Harbour', '---', 'Old Town sleeps.');
    expect(ok(rewriteDocumentText('a.md', bodyOnly, rename)).text).toBe(file('---', 'name:   Harbour', '---', 'New Town sleeps.'));
  });

  it('skips unreadable front matter that holds the term, and still rewrites the body', () => {
    const text = '---\nname: [Old Town\n---\nOld Town.\n';
    const result = ok(rewriteDocumentText('a.md', text, rename));
    expect(result.frontMatterSkipped).toBe(true);
    expect(result.count).toBe(1);
    expect(result.text).toBe('---\nname: [Old Town\n---\nNew Town.\n');
  });
});

describe('rewriteDocumentText: structural front matter', () => {
  // A wardrobe item's `types` is matched against a fixed vocabulary and its
  // `componentItems` against other items' file names; rewriting either makes
  // the item unreadable or orphans its components.
  const garment = [
    '---',
    'title: Silk top',
    'types: [top]',
    'componentItems:',
    '  - red-dress',
    'kind: item',
    '---',
    'A top worn over the red dress.',
    '',
  ].join('\n');

  it('leaves types, componentItems and kind alone and rewrites the prose', () => {
    const top = ok(rewriteDocumentText('Wardrobe/silk.md', garment, createTextMatcher('top', 'shirt')));
    expect(top.text).toContain('types: [top]');
    expect(top.text).toContain('title: Silk shirt');
    expect(top.text).toContain('A shirt worn over');
    expect(top.count).toBe(2);

    const red = ok(rewriteDocumentText('Wardrobe/silk.md', garment, createTextMatcher('red', 'blue')));
    expect(red.text).toContain('  - red-dress');
    expect(red.text).toContain('over the blue dress');
    expect(red.count).toBe(1);

    const item = ok(rewriteDocumentText('Inventory/x.md', garment, createTextMatcher('item', 'thing')));
    expect(item.text).toBe(garment);
    expect(item.count).toBe(0);
  });
});

describe('rewriteDocumentText: JSON round trip', () => {
  it('keeps a one-line file on one line, trailing newline and all', () => {
    const result = ok(rewriteDocumentText('a.json', '{"place":"Old Town","n":1}\n', rename));
    expect(result.text).toBe('{"place":"New Town","n":1}\n');
  });

  it('keeps a __proto__ key', () => {
    const result = ok(rewriteDocumentText('a.json', '{"__proto__":"Old Town","place":"Old Town"}', rename));
    expect(result.text).toBe('{"__proto__":"New Town","place":"New Town"}');
  });
});

describe('rewriteDocumentText: JSON', () => {
  it('rewrites string values at any depth and keeps the indentation', () => {
    const text = JSON.stringify({ title: 'Old Town lamp', nested: { notes: ['from Old Town'] }, count: 2 }, null, 4) + '\n';
    const result = ok(rewriteDocumentText('Inventory/lamp.json', text, rename));
    expect(result.count).toBe(2);
    expect(result.text).toBe(
      JSON.stringify({ title: 'New Town lamp', nested: { notes: ['from New Town'] }, count: 2 }, null, 4) + '\n',
    );
  });

  it('never renames a key or rewrites an id', () => {
    const matcher = createTextMatcher('face', 'mask');
    const id = '1234abcd-face-4bcd-8abc-1234567890ab';
    const result = ok(rewriteDocumentText('a.json', JSON.stringify({ face: 'a face', id }), matcher));
    expect(JSON.parse(result.text)).toEqual({ face: 'a mask', id });
    expect(result.count).toBe(1);
  });

  it('finds a term that JSON stores escaped', () => {
    const matcher = createTextMatcher('say "hello"', 'wave');
    const result = ok(rewriteDocumentText('a.json', JSON.stringify({ line: 'They say "hello" twice' }), matcher));
    expect(JSON.parse(result.text)).toEqual({ line: 'They wave twice' });
  });

  it('keeps the JSON valid when the replacement holds a quote', () => {
    const matcher = createTextMatcher('Bob', 'Bob "the Builder"');
    const result = ok(rewriteDocumentText('a.json', '{"name":"Bob"}', matcher));
    expect(JSON.parse(result.text)).toEqual({ name: 'Bob "the Builder"' });
  });

  it('refuses a file that holds the term but is not JSON', () => {
    expect(rewriteDocumentText('a.json', '{ "name": Old Town', rename)).toEqual({ ok: false, reason: 'unparseable' });
  });

  it('passes over a broken file that does not hold the term', () => {
    const result = ok(rewriteDocumentText('a.json', '{ broken', rename));
    expect(result.count).toBe(0);
  });

  it('rewrites JSON lines one line at a time', () => {
    const text = '{"a":"Old Town"}\n\n{"b":"elsewhere"}\n';
    const result = ok(rewriteDocumentText('log.jsonl', text, rename));
    expect(result.text).toBe('{"a":"New Town"}\n\n{"b":"elsewhere"}\n');
    expect(result.count).toBe(1);
  });

  it('refuses JSON lines when a line with the term does not parse', () => {
    expect(rewriteDocumentText('log.jsonl', '{"a":"x"}\nOld Town, loose\n', rename)).toEqual({
      ok: false,
      reason: 'unparseable',
    });
  });
});
