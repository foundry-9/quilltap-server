import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { Character } from '@/lib/schemas/character.types'
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types'
import { outwardOf } from '@/lib/characters/outward/outward-of'
import { ROOM_VIEWER } from '@/lib/characters/outward/types'

// The figure as a seat's room view draws it: the character as themself.
const asFigure = (c: Character | Record<string, unknown>) => {
  const character = c as Character
  return { characterId: character.id, outward: outwardOf(character, ROOM_VIEWER) }
}

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

// The resolver is synchronous over a wearable pool; the pool load is stubbed.
const mockResolve = jest.fn<
  (
    pool: unknown,
    equipped: EquippedSlots,
  ) => {
    leafItemsBySlot: Record<
      import('@/lib/schemas/wardrobe.types').WardrobeItemType,
      { title: string; description?: string | null }[]
    >
  }
>()
jest.mock('@/lib/wardrobe/pool', () => ({
  loadWearablePool: jest.fn(async () => ({ characterId: 'char-1' })),
}))
jest.mock('@/lib/wardrobe/resolve-equipped', () => ({
  resolveEquippedOutfitForCharacter: (...args: unknown[]) =>
    (mockResolve as unknown as (...a: unknown[]) => unknown)(...args),
}))

const { buildCharacterAvatarPrompt } = require('@/lib/image-gen/avatar-prompt') as {
  buildCharacterAvatarPrompt: typeof import('@/lib/image-gen/avatar-prompt').buildCharacterAvatarPrompt
}

const repos = {} as never
const baseCharacter: Character = {
  id: 'char-1',
  name: 'Charlie',
  physicalDescription: {
    id: 'pd-1',
    mediumPrompt:
      'Portrait of a middle-aged man with fair skin and short, spiky gray hair. Plain off-white background.',
  },
} as unknown as Character

const equipped: EquippedSlots = {
  top: ['shirt-id'],
  bottom: ['pants-id'],
  footwear: ['shoes-id'],
  accessories: ['ring-id'],
  hair: [],
} as unknown as EquippedSlots

describe('buildCharacterAvatarPrompt', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockResolve.mockReturnValue({
      leafItemsBySlot: {
        top: [{ title: 'Charcoal gray dress shirt', description: 'button-down, sleeves rolled' }],
        bottom: [{ title: 'black Dockers', description: 'Black Dockers-brand khakis' }],
        footwear: [{ title: 'black Nike sneakers', description: 'All-black, no decorations' }],
        accessories: [{ title: 'wedding ring', description: 'gold band, left ring finger' }],
        hair: [],
      },
    })
  })

  it('separates the outfit list from surrounding text with blank lines', async () => {
    const { prompt, hasAppearance } = await buildCharacterAvatarPrompt(repos, asFigure(baseCharacter), {
      equippedSlots: equipped,
    })

    expect(hasAppearance).toBe(true)
    // Blank line precedes the markdown list so renderers recognize it.
    expect(prompt).toMatch(/background\.\n\n- \*\*/)
    // No "..": the trailing period on the physical description is not duplicated.
    expect(prompt).not.toMatch(/background\.\./)
    // Blank line after the list before the closing sentence.
    expect(prompt).toMatch(/\n\nCharacter portrait, detailed/)
  })

  it('omits the outfit block entirely when no equipped slots are passed', async () => {
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(baseCharacter), {})
    expect(prompt).not.toMatch(/\n\n- /)
    expect(prompt).toMatch(/three-quarter view\. Portrait of a middle-aged man/)
    expect(prompt).toMatch(/background\. Character portrait/)
  })

  it('returns an empty prompt when neither physical description nor outfit is available', async () => {
    const blank: Character = { ...baseCharacter, physicalDescription: null } as Character
    const { prompt, hasAppearance } = await buildCharacterAvatarPrompt(repos, asFigure(blank), {})
    expect(hasAppearance).toBe(false)
    expect(prompt).toBe('')
  })

  it('handles outfit-only characters by leading the list with a blank line after the intro', async () => {
    const blank: Character = { ...baseCharacter, physicalDescription: null } as Character
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(blank), { equippedSlots: equipped })
    expect(prompt).toMatch(/three-quarter view\.\n\n- \*\*/)
    expect(prompt).toMatch(/\n\nCharacter portrait, detailed/)
  })

  it('prefers headAndShouldersPrompt over mediumPrompt when both are set', async () => {
    const char: Character = {
      ...baseCharacter,
      physicalDescription: {
        id: 'pd-1',
        headAndShouldersPrompt: 'Head-and-shoulders crop: warm smile, jet-black wavy hair, open collar.',
        mediumPrompt: 'Full body, hourglass figure, full breasts, narrow waist, curved hips.',
      },
    } as unknown as Character
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(char), {})
    expect(prompt).toMatch(/Head-and-shoulders crop: warm smile/)
    // The full-body medium prompt (with below-crop anatomy) must NOT be used.
    expect(prompt).not.toMatch(/hourglass figure/)
  })

  it('falls back to mediumPrompt when headAndShouldersPrompt is empty', async () => {
    const char: Character = {
      ...baseCharacter,
      physicalDescription: {
        id: 'pd-1',
        headAndShouldersPrompt: '',
        mediumPrompt: 'Portrait of a middle-aged man with fair skin and short, spiky gray hair.',
      },
    } as unknown as Character
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(char), {})
    expect(prompt).toMatch(/Portrait of a middle-aged man/)
  })

  it('crops at the collarbone and emits no "topless"/"naked" wording for a bare-topped character', async () => {
    mockResolve.mockReturnValue({
      leafItemsBySlot: {
        top: [],
        bottom: [],
        footwear: [],
        accessories: [{ title: 'silver collar', description: 'thin choker' }],
        hair: [],
      },
    })
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(baseCharacter), { equippedSlots: equipped })
    // Tighter framing that keeps the chest out of frame.
    expect(prompt).toMatch(/cropped at the collarbone/)
    expect(prompt).toMatch(/chest and torso are outside the frame/)
    // The default head-and-shoulders intro is replaced, not appended.
    expect(prompt).not.toMatch(/head-and-shoulders crop, three-quarter view/)
    // None of the nudity-signalling wardrobe language that trips SFW moderation.
    expect(prompt).not.toMatch(/topless/)
    expect(prompt).not.toMatch(/naked/)
    // Above-the-collar accessories are still described.
    expect(prompt).toMatch(/silver collar/)
  })

  it('omits the wardrobe block for a bare-topped character with no accessories (never says "naked")', async () => {
    mockResolve.mockReturnValue({
      leafItemsBySlot: { top: [], bottom: [], footwear: [], accessories: [], hair: [] },
    })
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(baseCharacter), { equippedSlots: equipped })
    expect(prompt).toMatch(/cropped at the collarbone/)
    expect(prompt).not.toMatch(/topless/)
    expect(prompt).not.toMatch(/naked/)
    // No markdown wardrobe list at all.
    expect(prompt).not.toMatch(/\n- \*\*/)
  })

  // A hairdo is the most visible element of a head-and-shoulders portrait, so
  // it must survive BOTH branches — including the bare-top branch, whose guard
  // used to key on accessories alone.
  it('carries an equipped hairdo into a dressed character\'s prompt', async () => {
    mockResolve.mockReturnValue({
      leafItemsBySlot: {
        top: [{ title: 'Charcoal gray dress shirt' }],
        bottom: [{ title: 'black Dockers' }],
        footwear: [{ title: 'black Nike sneakers' }],
        accessories: [{ title: 'wedding ring' }],
        hair: [{ title: 'marcel waves' }],
      },
    })
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(baseCharacter), {
      equippedSlots: equipped,
    })
    expect(prompt).toMatch(/marcel waves/)
    expect(prompt).toMatch(/\*\*hair:\*\* marcel waves/)
  })

  it('carries the hairdo for a bare-topped character with NO accessories, still without nudity language', async () => {
    mockResolve.mockReturnValue({
      leafItemsBySlot: {
        top: [],
        bottom: [],
        footwear: [],
        accessories: [],
        hair: [{ title: 'a severe bun' }],
      },
    })
    const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(baseCharacter), {
      equippedSlots: equipped,
    })
    expect(prompt).toMatch(/cropped at the collarbone/)
    expect(prompt).toMatch(/a severe bun/)
    // The reworked guard must not let the "completely naked and unadorned"
    // fallback back in.
    expect(prompt).not.toMatch(/topless/)
    expect(prompt).not.toMatch(/naked/)
    expect(prompt).not.toMatch(/unadorned/)
  })

  it('reports the hair slot in leafCounts', async () => {
    mockResolve.mockReturnValue({
      leafItemsBySlot: {
        top: [{ title: 'shirt' }],
        bottom: [],
        footwear: [],
        accessories: [],
        hair: [{ title: 'braided crown' }],
      },
    })
    const { leafCounts } = await buildCharacterAvatarPrompt(repos, asFigure(baseCharacter), {
      equippedSlots: equipped,
    })
    expect(leafCounts.hair).toBe(1)
  })

  describe('a non-humanoid character', () => {
    const spheres: Character = {
      id: 'char-2',
      name: 'Orrery',
      pronouns: { subject: 'he', object: 'him', possessive: 'his' },
      physicalDescription: {
        id: 'pd-2',
        humanoid: false,
        headAndShouldersPrompt: 'stale crop text with a face',
        mediumPrompt: 'Seven interlocking brass spheres turning about one another',
      },
    } as unknown as Character

    it('drops the crop and the pronoun anchor, and says it is not humanoid', async () => {
      const { prompt, hasAppearance } = await buildCharacterAvatarPrompt(repos, asFigure(spheres))
      expect(hasAppearance).toBe(true)
      expect(prompt).toContain('single non-humanoid entity: Orrery')
      expect(prompt).toContain('its whole form in frame')
      expect(prompt).toContain('Seven interlocking brass spheres')
      expect(prompt).toMatch(/Not humanoid: no head, face, neck, shoulders/)
      expect(prompt).toContain('Only one subject in the image.')
      expect(prompt).not.toMatch(/head-and-shoulders crop|collarbone|\bman\b|person/)
      expect(prompt).not.toContain('stale crop text')
    })

    it('lists whatever it has on without cropping slots or nudity wording', async () => {
      mockResolve.mockReturnValue({
        leafItemsBySlot: { top: [], bottom: [], footwear: [], accessories: [{ title: 'silver chain' }], hair: [] },
      })
      const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(spheres), { equippedSlots: equipped })
      expect(prompt).toContain('silver chain')
      expect(prompt).not.toMatch(/naked|unadorned|collarbone/)
    })

    it('still builds a prompt with no prompt text and nothing equipped', async () => {
      const bare = { ...spheres, physicalDescription: { id: 'pd-3', humanoid: false } } as unknown as Character
      const { prompt, hasAppearance } = await buildCharacterAvatarPrompt(repos, asFigure(bare))
      expect(hasAppearance).toBe(true)
      expect(prompt).toMatch(/Not humanoid: no head/)
    })

    it('adds no outfit text when nothing is equipped', async () => {
      mockResolve.mockReturnValue({
        leafItemsBySlot: { top: [], bottom: [], footwear: [], accessories: [], hair: [] },
      })
      const { prompt } = await buildCharacterAvatarPrompt(repos, asFigure(spheres), { equippedSlots: equipped })
      expect(prompt).not.toMatch(/naked|unadorned|- \*\*/)
    })
  })
})
