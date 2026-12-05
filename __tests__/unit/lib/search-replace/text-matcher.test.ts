/**
 * The one matcher every search and replace uses: counting, replacing and
 * excerpting must agree, the replacement is always literal, and the prefilter
 * it offers a LIKE scan never loses a match.
 */

import { createTextMatcher, EXACT_MATCH } from '@/lib/search-replace/text-matcher';

const CI = { caseSensitive: false, wholeWord: false };
const WORD = { caseSensitive: true, wholeWord: true };

describe('createTextMatcher', () => {
  it('matches an exact substring by default', () => {
    const matcher = createTextMatcher('orchard', 'arbour');
    expect(matcher.options).toEqual(EXACT_MATCH);
    expect(matcher.count('The orchard and the Orchard and orchards')).toBe(2);
    expect(matcher.replace('The orchard and the Orchard')).toEqual({
      text: 'The arbour and the Orchard',
      count: 1,
    });
  });

  it('folds case when asked, and writes the replacement as typed', () => {
    const matcher = createTextMatcher('orchard', 'Arbour', CI);
    expect(matcher.replace('orchard ORCHARD Orchard')).toEqual({ text: 'Arbour Arbour Arbour', count: 3 });
  });

  it('treats the search text literally, regex syntax and all', () => {
    const matcher = createTextMatcher('a.b (c)', 'x');
    expect(matcher.count('a.b (c) and aXb (c)')).toBe(1);
  });

  it('writes $-patterns in the replacement literally', () => {
    const matcher = createTextMatcher('price', '$& costs $1');
    expect(matcher.replace('the price').text).toBe('the $& costs $1');
  });

  it('returns the same string, uncounted, when nothing matches', () => {
    const text = 'nothing to see';
    const result = createTextMatcher('orchard', 'arbour').replace(text);
    expect(result.count).toBe(0);
    expect(result.text).toBe(text);
  });

  it('matches nothing for an empty search text', () => {
    const matcher = createTextMatcher('', 'x');
    expect(matcher.count('anything')).toBe(0);
    expect(matcher.replace('anything')).toEqual({ text: 'anything', count: 0 });
    expect(matcher.prefilterText).toBeNull();
  });

  it('counts nothing in missing text', () => {
    const matcher = createTextMatcher('a', 'b');
    expect(matcher.count(null)).toBe(0);
    expect(matcher.count(undefined)).toBe(0);
    expect(matcher.excerpts(null, 3)).toEqual([]);
  });

  describe('whole words', () => {
    it('leaves the term alone inside a longer word', () => {
      const matcher = createTextMatcher('Al', 'Albert', WORD);
      expect(matcher.replace('Al, Also and Malory met Al.').text).toBe('Albert, Also and Malory met Albert.');
    });

    it('still finds a possessive and a hyphenated use', () => {
      const matcher = createTextMatcher('Al', 'Bert', WORD);
      expect(matcher.replace("Al's hat; pro-Al sentiment").text).toBe("Bert's hat; pro-Bert sentiment");
    });

    it('counts accented letters and digits as part of a word', () => {
      const matcher = createTextMatcher('caf', 'x', WORD);
      expect(matcher.count('café caf caf9 caf_')).toBe(1);
    });

    it('applies the boundary only where the term itself ends in a word character', () => {
      const matcher = createTextMatcher('(Al)', '[Al]', WORD);
      expect(matcher.replace('see(Al)here').text).toBe('see[Al]here');
    });

    it('matches a phrase as a unit', () => {
      const matcher = createTextMatcher('Old Town', 'New Town', WORD);
      expect(matcher.replace('Old Town, Old Townsend, Cold Town').text).toBe('New Town, Old Townsend, Cold Town');
    });
  });

  describe('excerpts', () => {
    it('gives the match with text on either side, on one line', () => {
      const [excerpt] = createTextMatcher('key', 'latch').excerpts('She hid\nthe key\nunder the mat.', 5);
      expect(excerpt).toEqual({ before: 'She hid the ', match: 'key', after: ' under the mat.' });
    });

    it('marks text that was cut short, and honours the limit', () => {
      const long = `${'a'.repeat(100)} key ${'b'.repeat(100)} key`;
      const excerpts = createTextMatcher('key', 'x').excerpts(long, 1);
      expect(excerpts).toHaveLength(1);
      expect(excerpts[0].before.startsWith('…')).toBe(true);
      expect(excerpts[0].after.endsWith('…')).toBe(true);
    });

    it('keeps the match as it stands in the source under case folding', () => {
      const [excerpt] = createTextMatcher('key', 'x', CI).excerpts('the KEY', 1);
      expect(excerpt.match).toBe('KEY');
    });
  });

  describe('prefilterText', () => {
    it('is the term itself when it is ASCII or the match is case-sensitive', () => {
      expect(createTextMatcher('Harbour', 'x', CI).prefilterText).toBe('Harbour');
      expect(createTextMatcher('École', 'x', EXACT_MATCH).prefilterText).toBe('École');
    });

    it('is the longest ASCII run for a case-folded term with other letters', () => {
      // LIKE folds ASCII case only: "école" would be missed by a scan for "École".
      expect(createTextMatcher('École Normale', 'x', CI).prefilterText).toBe('cole Normale');
    });

    it('is null when a case-folded term has no ASCII at all', () => {
      expect(createTextMatcher('Москва', 'x', CI).prefilterText).toBeNull();
      // No letter in it has a case, so it can only match itself.
      expect(createTextMatcher('東京タワー', 'x', CI).prefilterText).toBe('東京タワー');
    });
  });
});
