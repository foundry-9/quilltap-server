/**
 * The line under an enlarged gallery picture: source, owner, day painted and
 * whether it is the current one.
 */

import { galleryProvenance } from '@/lib/ui/salon/gallery-provenance'

const created = '2026-11-03T12:00:00Z'
const day = new Date(created).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

const line = (over: Record<string, unknown> = {}) =>
  galleryProvenance({ source: 'generated', characterName: undefined, createdAt: created, isCurrent: false, ...over } as never)

describe('galleryProvenance', () => {
  it('joins source, owner, day and currency', () => {
    expect(day).toMatch(/3/)
    expect(line({ characterName: 'Ada', isCurrent: true })).toBe(
      `Generated in this conversation · Ada · painted ${day} · current`,
    )
  })

  it.each([
    ['story-background', 'Story background'],
    ['avatar', 'Avatar, repainted during this conversation'],
    ['portrait', 'Standing portrait'],
    ['attachment', 'Attached beneath a message'],
    ['kept', 'Brought out of a photo album'],
    ['inline', 'Woven into the prose'],
  ])('describes a %s picture', (source, words) => {
    expect(line({ source })).toBe(`${words} · painted ${day}`)
  })

  it.each(['not a date', '1970-01-01T00:00:00Z', '1969-06-01T00:00:00Z', ''])('gives no day for %j', (createdAt) => {
    expect(line({ createdAt })).toBe('Generated in this conversation')
  })
})
