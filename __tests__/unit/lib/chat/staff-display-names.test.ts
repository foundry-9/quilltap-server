/**
 * How a `systemSender` is named and pictured: known members, no sender, a
 * sender from a newer build, and Carina, who has no face of her own.
 */

import { staffAvatar, staffDisplayName } from '@/lib/chat/staff-display-names'

describe('staffDisplayName', () => {
  it('spells out a member of staff', () => {
    expect(staffDisplayName('commonplaceBook')).toBe('The Commonplace Book')
    expect(staffDisplayName('suparna')).toBe('Suparṇā')
    expect(staffDisplayName('carina')).toBe('Carina')
  })

  it('is empty for an ordinary message', () => {
    expect(staffDisplayName(null)).toBe('')
    expect(staffDisplayName(undefined)).toBe('')
    expect(staffDisplayName('')).toBe('')
  })

  it('shows the raw tag of a sender it does not know', () => {
    expect(staffDisplayName('brassOrrery')).toBe('brassOrrery')
  })
})

describe('staffAvatar', () => {
  it('gives the name and face, with no epithet for most', () => {
    expect(staffAvatar('host')).toEqual({ name: 'The Host', title: null, avatarUrl: '/images/avatars/host-avatar.webp' })
  })

  it('adds the Croupier to Pascal', () => {
    expect(staffAvatar('pascal')).toEqual({
      name: 'Pascal',
      title: 'the Croupier',
      avatarUrl: '/images/avatars/pascal-avatar.webp',
    })
  })

  it('answers null when the bubble is to be resolved another way', () => {
    expect(staffAvatar('carina')).toBeNull()
    expect(staffAvatar('brassOrrery')).toBeNull()
    expect(staffAvatar(null)).toBeNull()
    expect(staffAvatar('')).toBeNull()
  })
})
