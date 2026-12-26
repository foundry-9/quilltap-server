/**
 * Novel-detail extraction: the proper nouns, dates, amounts, measures and
 * technical terms a retelling carries that the memory it reinforces does not.
 *
 * Deterministic and regex-based (no LLM call), pure, safe in the job child.
 * `foldInto` turns what it finds into `[+]` footnotes; the create path's
 * episodic safety net uses it to recover entities and a date phrase the
 * extractor left out.
 *
 * @module memory/admission/novel-details
 */

import { nameAppears } from '../about-character-resolution'

/** Common stop words to filter out of proper noun detection */
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
  'of', 'with', 'by', 'from', 'as', 'is', 'was', 'are', 'were', 'be',
  'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will',
  'would', 'could', 'should', 'may', 'might', 'shall', 'can', 'this',
  'that', 'these', 'those', 'it', 'its', 'i', 'he', 'she', 'we', 'they',
  'me', 'him', 'her', 'us', 'them', 'my', 'his', 'our', 'their', 'your',
  'not', 'no', 'if', 'then', 'so', 'up', 'out', 'just', 'also', 'very',
  'about', 'into', 'over', 'after', 'before', 'between', 'through',
  'during', 'without', 'again', 'further', 'once', 'here', 'there',
  'when', 'where', 'why', 'how', 'all', 'each', 'every', 'both', 'few',
  'more', 'most', 'other', 'some', 'such', 'only', 'own', 'same', 'than',
  'too', 'now', 'new', 'old', 'first', 'last', 'long', 'great', 'little',
  'right', 'big', 'high', 'small', 'large', 'next', 'early', 'young',
  'important', 'public', 'bad', 'good', 'said', 'told', 'asked', 'went',
  'came', 'made', 'got', 'see', 'know', 'think', 'want', 'say', 'tell',
])

/**
 * Letters of scripts that write other words or particles against a name with no
 * space, where a neighbouring letter does not mean a longer word.
 */
const UNSPACED_LETTER =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu

/**
 * Text as {@link textHolds} compares it: letters of unspaced scripts stand
 * apart, and a grouped or decimal number is one word ("100" is not in "100,000").
 */
function forComparison(text: string): string {
  return text.replace(UNSPACED_LETTER, ' $& ').replace(/(\d)[.,](?=\d)/g, '$1_').trim()
}

/**
 * Whether `text` already has `detail`, as whole words and in any letter case.
 * A plain substring test would find Ann in "planned" and lose her (#1022).
 */
export function textHolds(text: string, detail: string): boolean {
  return nameAppears([forComparison(detail)], forComparison(text))
}

/**
 * Extract novel details from candidate content that are not in existing content.
 *
 * Deterministic, regex-based (no LLM call): the details {@link detailsIn} the
 * candidate, less those the existing content has too or already holds in its
 * words ({@link textHolds}). Text never has a detail that is novel to itself.
 */
export function extractNovelDetails(candidateContent: string, existingContent: string): string[] {
  const known = new Set(detailsIn(existingContent).map((d) => d.toLowerCase()))
  return detailsIn(candidateContent).filter(
    (d) => !known.has(d.toLowerCase()) && !textHolds(existingContent, d),
  )
}

/**
 * The details a text carries, each once:
 * 1. Proper nouns (uppercase words not sentence-initial, not stop words)
 * 2. Numbers, dates (various patterns), currency amounts
 * 3. Technical terms (CamelCase, acronyms)
 */
function detailsIn(content: string): string[] {
  const details: string[] = []
  const seen = new Set<string>()

  const add = (detail: string) => {
    const normalized = detail.trim()
    if (normalized.length > 1 && !seen.has(normalized.toLowerCase())) {
      seen.add(normalized.toLowerCase())
      details.push(normalized)
    }
  }

  // 1. Proper nouns: uppercase words not at sentence start, not stop words
  // Split into sentences, then check words
  const sentences = content.split(/[.!?]+/)
  for (const sentence of sentences) {
    const words = sentence.trim().split(/\s+/)
    for (let i = 1; i < words.length; i++) { // Skip index 0 (sentence-initial)
      const word = words[i]
      // Remove trailing punctuation for the check
      const cleanWord = word.replace(/[,;:'")\]}>]+$/, '').replace(/^['"(\[{<]+/, '')
      if (
        cleanWord.length > 1 &&
        /^[A-Z][a-z]+/.test(cleanWord) &&
        !STOP_WORDS.has(cleanWord.toLowerCase())
      ) {
        add(cleanWord)
      }
    }
  }

  // 2. Numbers and dates
  // Dates: various formats (YYYY-MM-DD, MM/DD/YYYY, Month Day Year, etc.)
  const datePatterns = [
    /\b\d{4}-\d{2}-\d{2}\b/g,                         // 2024-01-15
    /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,                 // 1/15/2024
    /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:,?\s+\d{4})?\b/gi, // January 15, 2024
    /\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)(?:\s+\d{4})?\b/gi,   // 15 January 2024
  ]
  for (const pattern of datePatterns) {
    const matches = content.match(pattern) || []
    for (const match of matches) {
      add(match)
    }
  }

  // Currency amounts: $100, $1,234.56, etc.
  const currencyMatches = content.match(/\$[\d,]+(?:\.\d{2})?\b/g) || []
  for (const match of currencyMatches) {
    add(match)
  }

  // Standalone numbers with context (age, quantity, etc.)
  const numberMatches = content.match(/\b\d+(?:\.\d+)?(?:\s*(?:years?|months?|days?|hours?|minutes?|miles?|km|lbs?|kg|ft|cm|percent|%|times?))\b/gi) || []
  for (const match of numberMatches) {
    add(match.trim())
  }

  // 3. Technical terms: CamelCase words, acronyms (2+ uppercase letters)
  const camelCaseMatches = content.match(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g) || []
  for (const match of camelCaseMatches) {
    add(match)
  }

  const acronymMatches = content.match(/\b[A-Z]{2,}\b/g) || []
  for (const match of acronymMatches) {
    if (!STOP_WORDS.has(match.toLowerCase())) {
      add(match)
    }
  }

  return details
}
