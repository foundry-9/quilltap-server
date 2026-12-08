/**
 * @jest-environment node
 *
 * The one query stop-word list (refactor-4-17-first-party-plugins.md §5.11).
 *
 * `QUERY_STOP_WORDS` must equal the built-in embeddings plugin's `STOP_WORDS`:
 * that list fixes the vocabulary of every stored built-in vector, so the plugin
 * keeps its own copy and this test fails when either side changes alone. The
 * two host sites that used to carry their own lists — keyword fallback search
 * and the Commonplace Book's text recall — read it.
 */

jest.unmock('@/lib/embedding/embedding-service')

import { QUERY_STOP_WORDS } from '@/lib/text/stop-words'
import { STOP_WORDS as PLUGIN_STOP_WORDS } from '@/plugins/dist/qtap-plugin-builtin-embeddings/porter-stemmer'
import { extractSearchTerms } from '@/lib/embedding/embedding-service'
import { significantQueryWords } from '@/lib/memory/recall/gather'

const sorted = (set: ReadonlySet<string>) => [...set].sort()

describe('QUERY_STOP_WORDS', () => {
  it('equals the built-in embeddings plugin\'s STOP_WORDS', () => {
    expect(sorted(QUERY_STOP_WORDS)).toEqual(sorted(PLUGIN_STOP_WORDS))
  })

  it('holds the 126 words of the plugin\'s list', () => {
    expect(QUERY_STOP_WORDS.size).toBe(126)
    for (const word of ['the', 'about', 'against', 'further', 'having', 'doing', 'ought', 'they', 'themselves', 'here', 'there']) {
      expect(QUERY_STOP_WORDS.has(word)).toBe(true)
    }
  })

  it('leaves out the modal and connective words the old host lists carried', () => {
    for (const word of ['may', 'might', 'shall', 'must', 'need', 'dare', 'used', 'yet', 'both', 'either', 'neither', 'also', 'any', 'because', 'while', 'although', 'though']) {
      expect(QUERY_STOP_WORDS.has(word)).toBe(false)
    }
  })

  it('is lower-case, one word per entry', () => {
    for (const word of QUERY_STOP_WORDS) {
      expect(word).toMatch(/^[a-z]+$/)
    }
  })
})

describe('the sites that read QUERY_STOP_WORDS', () => {
  it('keyword fallback search drops the shared list and keeps the words it no longer lists', () => {
    const { keywords } = extractSearchTerms('lantern about against further because although might')
    expect(keywords.sort()).toEqual(['although', 'because', 'lantern', 'might'])
  })

  it('text recall drops the shared list and keeps the modals it no longer lists', () => {
    expect(significantQueryWords('they found the lantern here and might shall')).toEqual(['found', 'lantern', 'might', 'shall'])
  })
})
