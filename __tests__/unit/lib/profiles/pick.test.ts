/**
 * The one default pick (`pickProfileId`, profile-kernel spec §5.9): the
 * preferred id when the list holds it and it is usable, else the default when
 * it is usable, else the first usable (`'first'`) or nothing (`'none'`).
 */

import { pickProfile, pickProfileId } from '@/lib/profiles/pick'

const p = (id: string, isDefault = false, ok = true) => ({ id, isDefault, ok })
const usable = (profile: { ok: boolean }) => profile.ok

describe('pickProfileId', () => {
  it('takes the preferred id when the list holds it', () => {
    expect(pickProfileId([p('a', true), p('b')], { preferredId: 'b', lastResort: 'none' })).toBe('b')
  })

  it('ignores a preferred id the list does not hold, or that is not usable', () => {
    const profiles = [p('a', true), p('b', false, false)]
    expect(pickProfileId(profiles, { preferredId: 'gone', lastResort: 'none' })).toBe('a')
    expect(pickProfileId(profiles, { preferredId: 'b', usable, lastResort: 'none' })).toBe('a')
  })

  it('takes the default, the first usable one when several are marked', () => {
    expect(pickProfileId([p('a'), p('b', true), p('c', true)], { lastResort: 'none' })).toBe('b')
    expect(pickProfileId([p('a'), p('b', true, false), p('c', true)], { usable, lastResort: 'none' })).toBe('c')
  })

  it("'first' falls to the first usable profile", () => {
    expect(pickProfileId([p('a'), p('b')], { lastResort: 'first' })).toBe('a')
    expect(pickProfileId([p('a', true, false), p('b', false, false), p('c')], { usable, lastResort: 'first' })).toBe('c')
  })

  it("'none' answers null without a usable default", () => {
    expect(pickProfileId([p('a'), p('b')], { lastResort: 'none' })).toBeNull()
    expect(pickProfileId([p('a', true, false), p('b')], { usable, lastResort: 'none' })).toBeNull()
  })

  it('answers null for an empty list, or when nothing is usable', () => {
    expect(pickProfileId([], { lastResort: 'first' })).toBeNull()
    expect(pickProfileId([p('a', true, false)], { usable, lastResort: 'first' })).toBeNull()
  })

  it('reads a null or missing isDefault as not the default', () => {
    expect(pickProfileId([{ id: 'a', isDefault: null }, { id: 'b' }], { lastResort: 'none' })).toBeNull()
  })
})

describe('pickProfile', () => {
  it('answers the profile itself', () => {
    const b = p('b', true)
    expect(pickProfile([p('a'), b], { lastResort: 'none' })).toBe(b)
    expect(pickProfile([p('a')], { lastResort: 'none' })).toBeNull()
  })
})
