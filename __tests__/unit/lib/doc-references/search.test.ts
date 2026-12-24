/**
 * When one `#` typeahead search term is the same query as another, still being
 * typed: one is the start of the other, ignoring case.
 */

import { isSameQueryInProgress } from '@/lib/doc-references/search'

describe('isSameQueryInProgress', () => {
  it('holds while the writer types on or rubs out, whatever the case', () => {
    expect(isSameQueryInProgress('sce', 'scen')).toBe(true)
    expect(isSameQueryInProgress('scen', 'sce')).toBe(true)
    expect(isSameQueryInProgress('Scen', 'sCENES')).toBe(true)
    expect(isSameQueryInProgress('sCENES', 'Scen')).toBe(true)
    expect(isSameQueryInProgress('scen', 'scen')).toBe(true)
  })

  it('does not hold between two different terms, even where one holds the other', () => {
    expect(isSameQueryInProgress('scen', 'outl')).toBe(false)
    expect(isSameQueryInProgress('scenes', 'cene')).toBe(false)
  })

  it('does not hold when either term is missing or empty', () => {
    expect(isSameQueryInProgress(undefined, 'scen')).toBe(false)
    expect(isSameQueryInProgress(null, 'scen')).toBe(false)
    expect(isSameQueryInProgress(['scen'], 'scen')).toBe(false)
    expect(isSameQueryInProgress('', 'scen')).toBe(false)
    expect(isSameQueryInProgress('scen', '')).toBe(false)
  })
})
