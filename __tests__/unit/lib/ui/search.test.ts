/**
 * The search bar's and dialog's pure pieces: option ids, match dates, the
 * request address, modified clicks and whether the list holds anything.
 */

import { formatWhen, isModifiedClick, resultListHasOptions, searchOptionId, searchUrl } from '@/lib/ui/search'

describe('searchOptionId', () => {
  it('joins the parts and replaces what an id should not hold', () => {
    expect(searchOptionId('list', 'chats', 'a b/c.d')).toBe('list-chats-a_b_c_d')
    expect(searchOptionId(':r1:', 'x_y-2')).toBe(':r1:-x_y-2')
  })
})

describe('formatWhen', () => {
  it('gives a short date and time', () => {
    const said = formatWhen('2026-03-05T14:07:00.000Z')
    expect(said).toContain('Mar')
    expect(said).toMatch(/\b5\b/)
    expect(said).toContain('07')
    expect(said).not.toContain('2026')
  })

  it('says nothing for a date that cannot be read', () => {
    expect(formatWhen('not a date')).toBe('')
  })
})

describe('searchUrl', () => {
  it('pages a single type', () => {
    expect(searchUrl('a & b', ['chats'], 40)).toBe('/api/v1/ui/search?q=a%20%26%20b&types=chats&perType=20&offset=40')
  })

  it('asks for each type’s best few when there are several', () => {
    expect(searchUrl('x', ['chats', 'tags'], 40)).toBe('/api/v1/ui/search?q=x&types=chats,tags&perType=5')
  })
})

describe('isModifiedClick', () => {
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

  it('is false for a plain primary click', () => {
    expect(isModifiedClick(click)).toBe(false)
  })

  it.each([{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }])(
    'leaves %j to the browser',
    (over) => {
      expect(isModifiedClick({ ...click, ...over })).toBe(true)
    },
  )
})

describe('resultListHasOptions', () => {
  it('is true when either kind of row is present', () => {
    expect(resultListHasOptions(0, 0)).toBe(false)
    expect(resultListHasOptions(1, 0)).toBe(true)
    expect(resultListHasOptions(0, 1)).toBe(true)
  })
})
