/**
 * What a search and replace does to one memory.
 *
 * Pure, so the rewrite is computed from the row as read and the write can go
 * through `updateMemory` with the old row as its baseline (bug 233): the
 * preview counts the rows this plan changes, and the execution writes exactly
 * those.
 *
 * @module search-replace/memory-plan
 */

import type { Memory } from '@/lib/schemas/types';
import type { MemoryEditPatch } from '@/lib/memory/admission';
import { isOriginKeyword } from '@/lib/memory/origin-keywords';
import type { MatchExcerpt, TextMatcher } from './text-matcher';

export interface MemoryRewrite {
  /** The fields to hand `updateMemory`. */
  patch: MemoryEditPatch;
  /** Occurrences replaced across content, summary and keywords. */
  occurrences: number;
  /** A few occurrences, each named by the field it is in. */
  excerpts: Array<{ field: 'content' | 'summary' | 'keywords'; excerpt: MatchExcerpt }>;
}

/**
 * The fields of one memory a replace would rewrite: content, summary and
 * keywords. Null when the term appears in none of them. A marker of origin
 * among the keywords is not text to rewrite: `updateMemory` would put it back,
 * so it is neither changed nor counted.
 */
export function planMemoryRewrite(
  memory: Pick<Memory, 'content' | 'summary' | 'keywords'>,
  matcher: TextMatcher,
  excerptLimit = 0,
): MemoryRewrite | null {
  const patch: MemoryEditPatch = {};
  const excerpts: MemoryRewrite['excerpts'] = [];
  let occurrences = 0;

  const take = (field: 'content' | 'summary' | 'keywords', text: string) => {
    for (const excerpt of matcher.excerpts(text, excerptLimit - excerpts.length)) {
      excerpts.push({ field, excerpt });
    }
  };

  const content = matcher.replace(memory.content ?? '');
  if (content.count > 0) {
    patch.content = content.text;
    occurrences += content.count;
    take('content', memory.content);
  }

  const summary = matcher.replace(memory.summary ?? '');
  if (summary.count > 0) {
    patch.summary = summary.text;
    occurrences += summary.count;
    take('summary', memory.summary);
  }

  if (memory.keywords && memory.keywords.length > 0) {
    let keywordHits = 0;
    const keywords = memory.keywords.map((keyword) => {
      if (isOriginKeyword(keyword)) return keyword;
      const replaced = matcher.replace(keyword);
      if (replaced.count > 0) {
        keywordHits += replaced.count;
        take('keywords', keyword);
      }
      return replaced.text;
    });
    if (keywordHits > 0) {
      patch.keywords = keywords;
      occurrences += keywordHits;
    }
  }

  return occurrences > 0 ? { patch, occurrences, excerpts } : null;
}
