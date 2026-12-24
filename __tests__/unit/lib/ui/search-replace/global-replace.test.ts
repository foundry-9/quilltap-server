/**
 * Global Search & Replace: what a preview adds up to over the checked classes,
 * how a class's finding reads, and which caches a replace makes stale.
 */

import { queryKeys } from '@/lib/query/keys'
import { ALL_CHECKED, describeFound, REWRITTEN_NAMESPACES, summarizeChecked } from '@/lib/ui/search-replace/global-replace'

const target = (id: string, records: number, occurrences: number) => ({ id, records, occurrences, samples: [], notes: [] })
const preview = {
  targets: [target('messages', 12, 31), target('memories', 0, 0), target('chat-titles', 3, 4)],
  totalRecords: 15,
  totalOccurrences: 35,
} as never

describe('summarizeChecked', () => {
  it('adds up the checked classes that have matches', () => {
    expect(summarizeChecked(preview, ALL_CHECKED)).toEqual({ occurrences: 35, records: 15, classes: 2 })
    expect(summarizeChecked(preview, new Set(['chat-titles', 'memories']))).toEqual({
      occurrences: 4,
      records: 3,
      classes: 1,
    })
  })

  it('is nothing before a preview', () => {
    expect(summarizeChecked(null, ALL_CHECKED)).toEqual({ occurrences: 0, records: 0, classes: 0 })
  })
})

describe('describeFound', () => {
  it('counts records and occurrences in their own nouns', () => {
    expect(describeFound('messages', target('messages', 12, 31) as never)).toBe('12 messages · 31 occurrences')
    expect(describeFound('messages', target('messages', 1, 1) as never)).toBe('1 message · 1 occurrence')
    expect(describeFound('messages', target('messages', 1200, 3100) as never)).toBe('1,200 messages · 3,100 occurrences')
  })

  it('says nothing was found', () => {
    expect(describeFound('messages', target('messages', 0, 0) as never)).toBe('Nothing found')
  })
})

describe('REWRITTEN_NAMESPACES', () => {
  it('covers the text a replace can rewrite', () => {
    for (const ns of [queryKeys.chats, queryKeys.characters, queryKeys.memories, queryKeys.mountPoints, queryKeys.documents]) {
      expect(REWRITTEN_NAMESPACES).toContainEqual(ns.all)
    }
  })
})
