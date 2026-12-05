/**
 * The one text matcher search and replace uses.
 *
 * Every search-and-replace surface (the Library's global tool, the per-chat
 * and per-character wizard, a character's Rename / Replace) finds and rewrites
 * text through {@link createTextMatcher}, so "does this text contain the term"
 * and "what does it become" are decided once: the preview counts with the
 * same matcher the execution rewrites with, and the two cannot disagree.
 *
 * Pure: no I/O, safe on the client and in the job child.
 *
 * @module search-replace/text-matcher
 */

/** How a search term is matched. */
export interface TextMatchOptions {
  /** `false` folds letter case (Unicode simple case folding). */
  caseSensitive: boolean;
  /**
   * Match only where the term stands alone: no letter, digit or underscore
   * directly before a term that starts with one, nor directly after a term
   * that ends with one. `Al` then leaves `Also` and `Malory` untouched, and
   * still finds `Al's`.
   */
  wholeWord: boolean;
}

/** An exact substring match: the per-chat wizard's long-standing behaviour. */
export const EXACT_MATCH: TextMatchOptions = Object.freeze({ caseSensitive: true, wholeWord: false });

/** One occurrence with a little of the text around it, for a preview row. */
export interface MatchExcerpt {
  /** Text before the match (an ellipsis leads it when it was cut short). */
  before: string;
  /** The matched text as it stands in the source. */
  match: string;
  /** Text after the match (an ellipsis trails it when it was cut short). */
  after: string;
}

export interface TextMatcher {
  readonly searchText: string;
  readonly replaceText: string;
  readonly options: TextMatchOptions;
  /**
   * Text a case-insensitive-for-ASCII substring scan (SQLite's `LIKE`) can
   * use to narrow candidates without losing any: every text this matcher
   * matches contains it under that scan. Null when no such text exists and
   * the caller must look at every record.
   */
  readonly prefilterText: string | null;
  /** How many times the term occurs. Zero for empty or missing text. */
  count(text: string | null | undefined): number;
  /** The text with every occurrence replaced, and how many there were. */
  replace(text: string): { text: string; count: number };
  /** Up to `limit` occurrences, each with a little surrounding text. */
  excerpts(text: string | null | undefined, limit: number): MatchExcerpt[];
}

/** Characters of context kept on each side of an excerpt's match. */
const EXCERPT_CONTEXT_CHARS = 48;

const WORD_CHAR = '[\\p{L}\\p{N}_]';
const STARTS_WITH_WORD_CHAR = new RegExp(`^${WORD_CHAR}`, 'u');
const ENDS_WITH_WORD_CHAR = new RegExp(`${WORD_CHAR}$`, 'u');

/** Escape regular-expression syntax so a term matches literally. */
function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when every character is 7-bit ASCII. */
function isAscii(text: string): boolean {
  return /^[\x00-\x7f]*$/.test(text);
}

/**
 * The longest run of ASCII characters in `text`, or null when there is none.
 * A case-insensitive match of the whole term always contains this run, give
 * or take ASCII letter case, which is exactly what `LIKE` folds.
 */
function longestAsciiRun(text: string): string | null {
  let best = '';
  for (const run of text.match(/[\x00-\x7f]+/g) ?? []) {
    if (run.length > best.length) best = run;
  }
  return best.length > 0 ? best : null;
}

function prefilterTextFor(searchText: string, options: TextMatchOptions): string | null {
  if (searchText.length === 0) return null;
  // `LIKE` compares non-ASCII characters exactly, so a case-sensitive term,
  // or one with no non-ASCII letters to fold, is its own prefilter.
  if (options.caseSensitive || isAscii(searchText)) return searchText;
  // A term with no letter that has a case (CJK, digits, punctuation) matches
  // only itself, so it is its own prefilter too.
  if (searchText.toLowerCase() === searchText.toUpperCase()) return searchText;
  return longestAsciiRun(searchText);
}

function buildPattern(searchText: string, options: TextMatchOptions): RegExp {
  let source = escapeRegex(searchText);
  if (options.wholeWord) {
    const lead = STARTS_WITH_WORD_CHAR.test(searchText) ? `(?<!${WORD_CHAR})` : '';
    const trail = ENDS_WITH_WORD_CHAR.test(searchText) ? `(?!${WORD_CHAR})` : '';
    source = `${lead}(?:${source})${trail}`;
  }
  return new RegExp(source, options.caseSensitive ? 'gu' : 'giu');
}

/** Collapse runs of whitespace so an excerpt reads as one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/**
 * Build the matcher for one search term and its replacement.
 *
 * The replacement is always literal: `$&`, `$1` and the like in
 * `replaceText` are written out as typed, never read as patterns.
 */
export function createTextMatcher(
  searchText: string,
  replaceText: string,
  options: TextMatchOptions = EXACT_MATCH,
): TextMatcher {
  const resolved: TextMatchOptions = { caseSensitive: options.caseSensitive, wholeWord: options.wholeWord };
  const pattern = searchText.length > 0 ? buildPattern(searchText, resolved) : null;

  const count = (text: string | null | undefined): number => {
    if (!pattern || !text) return 0;
    let found = 0;
    for (const _match of text.matchAll(pattern)) found++;
    return found;
  };

  return {
    searchText,
    replaceText,
    options: resolved,
    prefilterText: prefilterTextFor(searchText, resolved),
    count,
    replace(text: string) {
      if (!pattern || !text) return { text, count: 0 };
      let found = 0;
      const replaced = text.replace(pattern, () => {
        found++;
        return replaceText;
      });
      return found === 0 ? { text, count: 0 } : { text: replaced, count: found };
    },
    excerpts(text: string | null | undefined, limit: number) {
      if (!pattern || !text || limit <= 0) return [];
      const found: MatchExcerpt[] = [];
      for (const match of text.matchAll(pattern)) {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        const from = Math.max(0, start - EXCERPT_CONTEXT_CHARS);
        const to = Math.min(text.length, end + EXCERPT_CONTEXT_CHARS);
        found.push({
          before: (from > 0 ? '…' : '') + oneLine(text.slice(from, start)),
          match: match[0],
          after: oneLine(text.slice(end, to)) + (to < text.length ? '…' : ''),
        });
        if (found.length >= limit) break;
      }
      return found;
    },
  };
}
