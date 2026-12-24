/**
 * The item editor's Picture section: the accepted types, a profile's name in
 * the picker, and the caption saying who drew the current picture.
 */

import { pictureCaption, profileLabel, WARDROBE_IMAGE_TYPES } from '@/lib/ui/wardrobe/item-image'

const picture = (fields: Record<string, unknown> = {}) => ({ fileId: 'f-1', source: 'UPLOADED', ...fields }) as never
const generation = (fields: Record<string, unknown> = {}) =>
  ({ current: 'f-1', profile: { id: 'p', name: 'Copper Canvas' }, rerouted: false, ...fields }) as never

describe('uploads', () => {
  it('takes the four picture types and no other', () => {
    expect([...WARDROBE_IMAGE_TYPES]).toEqual(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
  })
})

describe('profileLabel', () => {
  const profile = { id: 'p', name: 'Easel', provider: 'OPENAI', modelName: 'm' }

  it('names the profile, its model, and whether it is the default or uncensored', () => {
    expect(profileLabel(profile)).toBe('Easel — OPENAI/m')
    expect(profileLabel({ ...profile, isDefault: true, isDangerousCompatible: true })).toBe(
      'Easel (default) — OPENAI/m · uncensored',
    )
  })
})

describe('pictureCaption', () => {
  it('is nothing with no picture', () => {
    expect(pictureCaption(null, generation(), true)).toBeNull()
  })

  it('names the profile that just drew it, and a reroute', () => {
    expect(pictureCaption(picture({ source: 'GENERATED', model: 'flux' }), generation(), false)).toBe(
      'Drawn by Copper Canvas',
    )
    expect(pictureCaption(picture(), generation({ rerouted: true }), true)).toBe(
      'Drawn by Copper Canvas · rerouted to the uncensored desk · catalogue shot',
    )
  })

  it('reads the history once another picture is current', () => {
    const stale = generation({ current: 'f-2' })
    expect(pictureCaption(picture({ source: 'GENERATED', model: 'flux-pro' }), stale, true)).toBe(
      'Drawn by flux-pro · catalogue shot',
    )
    expect(pictureCaption(picture({ source: 'GENERATED' }), null, false)).toBe('Drawn to order')
    expect(pictureCaption(picture({ source: 'IMPORTED' }), null, false)).toBe('From the imported photograph')
    expect(pictureCaption(picture(), null, false)).toBe('Hung by hand')
  })
})
