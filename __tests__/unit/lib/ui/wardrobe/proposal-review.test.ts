/**
 * The wardrobe wizards' review pane: what is ticked to begin with, when an
 * outfit can be made of it, and when it still wants a title.
 */

import {
  EMPTY_OUTFIT,
  summarizeReview,
  toOutfitDraft,
  toReviewItems,
  type ReviewItem,
} from '@/lib/ui/wardrobe/proposal-review'

const proposed = { title: 'Coat', description: 'Red.', imagePrompt: 'red coat', types: ['top' as const], appropriateness: '' }
const outfit = { title: 'Evening', description: 'Smart.', appropriateness: 'dinner' }

const items = (...selected: boolean[]): ReviewItem[] => selected.map((s) => ({ ...proposed, selected: s }))
const reused = (...selected: boolean[]) => selected.map((s, i) => ({ id: `r${i}`, title: 'Hat', types: [], selected: s }))

describe('toReviewItems', () => {
  it('ticks everything and always gives a picture cue', () => {
    const review = toReviewItems([proposed, { ...proposed, imagePrompt: undefined as never }])
    expect(review.map((r) => [r.selected, r.imagePrompt])).toEqual([
      [true, 'red coat'],
      [true, ''],
    ])
  })
})

describe('toOutfitDraft', () => {
  it('ticks and fills the card for a named look of two pieces or more', () => {
    expect(toOutfitDraft(outfit, 2)).toEqual({ ...outfit, enabled: true, replace: true })
  })

  it('leaves it empty with no name or only one piece', () => {
    const blank = { enabled: false, title: '', description: '', appropriateness: '', replace: true }
    expect(toOutfitDraft(null, 4)).toEqual(blank)
    expect(toOutfitDraft(outfit, 1)).toEqual(blank)
  })
})

describe('summarizeReview', () => {
  const on = { ...EMPTY_OUTFIT, enabled: true, title: 'Evening' }

  it('counts the ticked pieces, new and old', () => {
    expect(summarizeReview(items(true, false, true), on, reused(true, false))).toEqual({
      selectedCount: 2,
      reusedCount: 1,
      outfitAvailable: true,
      willCreateOutfit: true,
      outfitTitleMissing: false,
    })
  })

  it('needs something new, and two pieces all told', () => {
    expect(summarizeReview(items(true), on).outfitAvailable).toBe(false)
    expect(summarizeReview(items(true), on, reused(true)).outfitAvailable).toBe(true)
    expect(summarizeReview(items(false), on, reused(true, true))).toMatchObject({
      outfitAvailable: false,
      willCreateOutfit: false,
    })
  })

  it('makes no outfit, and asks no title, with the card unticked', () => {
    expect(summarizeReview(items(true, true), { ...on, enabled: false, title: '' })).toMatchObject({
      outfitAvailable: true,
      willCreateOutfit: false,
      outfitTitleMissing: false,
    })
  })

  it('wants a title that is more than spaces', () => {
    expect(summarizeReview(items(true, true), { ...on, title: '   ' }).outfitTitleMissing).toBe(true)
  })
})
