/**
 * `normaliseRelativePath` is the one rule for a caller-supplied path inside a
 * store. Every write path normalises before it files a link, and several
 * normalise a path that has already been normalised once, so the result has to
 * be a fixed point and has to mean the same thing on every platform.
 */

import {
  isSafeRelativePath,
  isValidUtf8,
  normaliseRelativePath,
} from '@/lib/mount-index/path-utils';

describe('normaliseRelativePath', () => {
  it.each([
    ['Notes/a.md', 'Notes/a.md'],
    ['/Notes/a.md', 'Notes/a.md'],
    ['Notes/a.md/', 'Notes/a.md'],
    ['./Notes//a.md', 'Notes/a.md'],
    ['Notes/./a.md', 'Notes/a.md'],
    ['Notes/sub/../a.md', 'Notes/a.md'],
    ['Notes\\a.md', 'Notes/a.md'],
    ['.\\a.md', 'a.md'],
    ['Notes\\\\a.md', 'Notes/a.md'],
    ['\\Notes\\a.md\\', 'Notes/a.md'],
  ])('normalises %j to %j', (input, expected) => {
    expect(normaliseRelativePath(input)).toBe(expected);
  });

  it.each([
    'Notes/a.md',
    '.\\a.md',
    'Notes\\\\a.md',
    './Notes//sub/./a.md',
    '\\Notes\\sub\\..\\a.md',
    '//Notes///a.md//',
  ])('is a fixed point for %j', (input) => {
    const once = normaliseRelativePath(input);
    expect(normaliseRelativePath(once)).toBe(once);
    expect(once).not.toMatch(/\\|\/\/|^\.?\/|\/$/);
  });

  it.each(['..', '../a.md', 'Notes/../../a.md', '..\\a.md', 'Notes\\..\\..\\a.md', './../a.md'])(
    'refuses %j, which climbs out of the store',
    (input) => {
      expect(() => normaliseRelativePath(input)).toThrow(
        expect.objectContaining({ code: 'INVALID_PATH' }),
      );
    },
  );

  it.each(['', '.', '/', './', '\\', 'Notes/..'])('refuses %j, which names the root', (input) => {
    expect(() => normaliseRelativePath(input)).toThrow(
      expect.objectContaining({ code: 'INVALID_PATH' }),
    );
  });

  it.each(['', '.', '/', 'Notes/..'])('returns the root as an empty string for %j when allowed', (input) => {
    expect(normaliseRelativePath(input, { allowRoot: true })).toBe('');
  });

  it('still refuses a climbing path when the root is allowed', () => {
    expect(() => normaliseRelativePath('../a.md', { allowRoot: true })).toThrow(
      expect.objectContaining({ code: 'INVALID_PATH' }),
    );
  });
});

describe('isSafeRelativePath', () => {
  it('accepts what normaliseRelativePath produces from ordinary input', () => {
    expect(isSafeRelativePath(normaliseRelativePath('.\\Notes\\\\a.md'))).toBe(true);
  });

  it.each(['', '/abs/a.md', 'a//b', 'a/./b', 'a/../b', 'a\\b', 'a:b', 'a\u0000b', `${'x'.repeat(201)}`])(
    'refuses %j',
    (rel) => {
      expect(isSafeRelativePath(rel)).toBe(false);
    },
  );
});

describe('isValidUtf8', () => {
  it('accepts text, including multi-byte characters', () => {
    expect(isValidUtf8(Buffer.from('Suparṇā — naïve', 'utf-8'))).toBe(true);
    expect(isValidUtf8(Buffer.alloc(0))).toBe(true);
  });

  it('refuses bytes that would not come back the same', () => {
    expect(isValidUtf8(Buffer.from([0xff, 0xfe, 0x00, 0x41]))).toBe(false);
    expect(isValidUtf8(Buffer.from([0xc3]))).toBe(false);
    expect(isValidUtf8(Buffer.from('café', 'latin1'))).toBe(false);
  });
});
