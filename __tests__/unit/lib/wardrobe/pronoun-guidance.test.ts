/**
 * Wardrobe pronoun guidance: the offering rule, the normaliser, and the
 * frontmatter round-trip.
 */

jest.mock('@/lib/logger', () => {
  const base = { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() }
  return { logger: { ...base, child: jest.fn(() => base) } }
})

const {
  filterByPronounGuidance,
  fitsPronounGuidance,
  formatPronounGuidance,
  normalizePronounGuidance,
  applyPronounGuidanceChange,
  pronounGuidancePieces,
  pronounGuidanceWouldChange,
} = require('@/lib/wardrobe/pronoun-guidance') as typeof import('@/lib/wardrobe/pronoun-guidance')
const { standardPronounSubjectOf, STANDARD_PRONOUN_SUBJECTS } =
  require('@/lib/characters/pronoun-presets') as typeof import('@/lib/characters/pronoun-presets')
const { buildWardrobeItemFile } =
  require('@/lib/mount-index/character-vault') as typeof import('@/lib/mount-index/character-vault')
const { parseWardrobeItemFile } =
  require('@/lib/wardrobe/vault-parsers') as typeof import('@/lib/wardrobe/vault-parsers')
const { wardrobeItemFieldsSchema } =
  require('@/lib/schemas/wardrobe.types') as typeof import('@/lib/schemas/wardrobe.types')

import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'

const HE = { subject: 'he', object: 'him', possessive: 'his' }
const SHE = { subject: 'she', object: 'her', possessive: 'her' }
const XE = { subject: 'xe', object: 'xem', possessive: 'xyr' }
const NOW = '2026-01-01T00:00:00.000Z'

describe('pronoun presets', () => {
  it('lists the four Aurora presets by subject', () => {
    expect(STANDARD_PRONOUN_SUBJECTS).toEqual(['he', 'she', 'they', 'it'])
  })

  it('recognises a whole standard set and nothing else', () => {
    expect(standardPronounSubjectOf(HE)).toBe('he')
    expect(standardPronounSubjectOf({ subject: 'She', object: 'Her', possessive: 'Her' })).toBe('she')
    expect(standardPronounSubjectOf({ subject: 'they', object: 'them', possessive: 'his' })).toBeNull()
    expect(standardPronounSubjectOf(XE)).toBeNull()
    expect(standardPronounSubjectOf(null)).toBeNull()
  })
})

describe('normalizePronounGuidance', () => {
  it('keeps known subjects in picker order, de-duplicated', () => {
    expect(normalizePronounGuidance(['They', 'he', 'he', 'xe', 7])).toEqual(['he', 'they'])
  })

  it('reads a single string and a preset label', () => {
    expect(normalizePronounGuidance('she')).toEqual(['she'])
    expect(normalizePronounGuidance(['He/Him/His'])).toEqual(['he'])
  })

  it('reads anything else as no guidance', () => {
    expect(normalizePronounGuidance(undefined)).toEqual([])
    expect(normalizePronounGuidance({ he: true })).toEqual([])
  })
})

describe('fitsPronounGuidance', () => {
  const gown = { pronounGuidance: ['she', 'they'] }

  it('offers an item without guidance to everyone', () => {
    expect(fitsPronounGuidance({}, HE)).toBe(true)
    expect(fitsPronounGuidance({ pronounGuidance: [] }, HE)).toBe(true)
  })

  it('offers a guided item only to the pronouns it names', () => {
    expect(fitsPronounGuidance(gown, SHE)).toBe(true)
    expect(fitsPronounGuidance(gown, HE)).toBe(false)
  })

  it('offers everything to a character with custom or unset pronouns', () => {
    expect(fitsPronounGuidance(gown, XE)).toBe(true)
    expect(fitsPronounGuidance(gown, null)).toBe(true)
  })
})

describe('filterByPronounGuidance', () => {
  const items = [
    { id: 'gown', pronounGuidance: ['she'] },
    { id: 'suit', pronounGuidance: ['he'] },
    { id: 'boots' },
  ]

  it('drops what does not fit and counts it', () => {
    const { items: kept, hiddenCount } = filterByPronounGuidance(items, HE)
    expect(kept.map((i) => i.id)).toEqual(['suit', 'boots'])
    expect(hiddenCount).toBe(1)
  })

  it('always keeps the ids it is told to', () => {
    const { items: kept, hiddenCount } = filterByPronounGuidance(items, HE, new Set(['gown']))
    expect(kept.map((i) => i.id)).toEqual(['gown', 'suit', 'boots'])
    expect(hiddenCount).toBe(0)
  })
})

describe('formatPronounGuidance', () => {
  it('names the presets', () => {
    expect(formatPronounGuidance(['they', 'he'])).toBe('He/Him/His, They/Them/Their')
    expect(formatPronounGuidance(undefined)).toBe('')
  })
})

describe('wardrobe item schema', () => {
  it('accepts known guidance and refuses unknown values', () => {
    const base = { title: 'Gown', types: ['top'] }
    expect(wardrobeItemFieldsSchema.safeParse({ ...base, pronounGuidance: ['she', 'they'] }).success).toBe(true)
    expect(wardrobeItemFieldsSchema.safeParse({ ...base, pronounGuidance: ['xe'] }).success).toBe(false)
  })
})

describe('wardrobe frontmatter — pronounGuidance round-trip', () => {
  const makeItem = (overrides: Partial<WardrobeItem> = {}): WardrobeItem => ({
    id: '65becae7-4b63-495e-9dcf-81010fb28437',
    characterId: 'c1',
    title: 'Ball Gown',
    description: null,
    types: ['top', 'bottom'],
    componentItemIds: [],
    appropriateness: null,
    isDefault: false,
    replace: false,
    migratedFromClothingRecordId: null,
    archivedAt: null,
    folder: '',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  })
  const docFor = (content: string) =>
    ({
      content,
      fileName: 'Ball Gown.md',
      relativePath: 'Wardrobe/Ball Gown.md',
      mountPointId: 'm1',
      createdAt: NOW,
      updatedAt: NOW,
    }) as unknown as Parameters<typeof parseWardrobeItemFile>[0]

  it('writes the list and reads it back', () => {
    const md = buildWardrobeItemFile(makeItem({ pronounGuidance: ['they', 'she'] }), new Map())
    expect(md).toMatch(/pronounGuidance:/)
    expect(parseWardrobeItemFile(docFor(md), 'c1')!.pronounGuidance).toEqual(['she', 'they'])
  })

  it('omits the key when there is no guidance and reads back as absent', () => {
    const md = buildWardrobeItemFile(makeItem({ pronounGuidance: [] }), new Map())
    expect(md).not.toMatch(/pronounGuidance/)
    expect(parseWardrobeItemFile(docFor(md), 'c1')!.pronounGuidance).toBeUndefined()
  })

  it('drops hand-edited values it does not recognise', () => {
    const md = '---\ntitle: Ball Gown\ntypes: [top]\npronounGuidance: [She, xe]\n---\n'
    expect(parseWardrobeItemFile(docFor(md), 'c1')!.pronounGuidance).toEqual(['she'])
  })
})

describe('applyPronounGuidanceChange — the row menu\'s delta', () => {
  it('adds a set that is absent', () => {
    expect(applyPronounGuidanceChange([], { op: 'add', subject: 'she' })).toEqual(['she'])
    expect(applyPronounGuidanceChange(undefined, { op: 'add', subject: 'she' })).toEqual(['she'])
  })

  it('adding a set already present changes nothing', () => {
    expect(applyPronounGuidanceChange(['he', 'she'], { op: 'add', subject: 'she' })).toEqual(['he', 'she'])
  })

  it('removes a set, keeping the others', () => {
    expect(applyPronounGuidanceChange(['he', 'she'], { op: 'remove', subject: 'he' })).toEqual(['she'])
  })

  it('removing an absent set changes nothing', () => {
    expect(applyPronounGuidanceChange(['she'], { op: 'remove', subject: 'he' })).toEqual(['she'])
  })

  it('removing the last set leaves no guidance, the same as Everyone', () => {
    expect(applyPronounGuidanceChange(['she'], { op: 'remove', subject: 'she' })).toEqual([])
    expect(applyPronounGuidanceChange(['he', 'it'], { op: 'clear' })).toEqual([])
  })

  it('answers in picker order whatever order the ticks came in', () => {
    const afterIt = applyPronounGuidanceChange(['they'], { op: 'add', subject: 'it' })
    expect(applyPronounGuidanceChange(afterIt, { op: 'add', subject: 'he' })).toEqual(['he', 'they', 'it'])
  })

  it('pronounGuidanceWouldChange is true only when the stored list would differ', () => {
    expect(pronounGuidanceWouldChange({ pronounGuidance: ['she'] }, { op: 'add', subject: 'she' })).toBe(false)
    expect(pronounGuidanceWouldChange({}, { op: 'add', subject: 'she' })).toBe(true)
    expect(pronounGuidanceWouldChange({}, { op: 'clear' })).toBe(false)
    expect(pronounGuidanceWouldChange({ pronounGuidance: ['he'] }, { op: 'clear' })).toBe(true)
    expect(pronounGuidanceWouldChange({ pronounGuidance: ['he'] }, { op: 'remove', subject: 'she' })).toBe(false)
  })
})

describe('pronounGuidancePieces — which pieces a change on an outfit reaches', () => {
  const node = (id: string, componentItemIds: string[] = [], pronounGuidance: string[] = []) => ({
    id,
    componentItemIds,
    pronounGuidance,
  })

  it('walks nested outfits, ignores ids outside the wardrobe, and counts only what would differ', () => {
    const outfit = node('outfit', ['overalls', 'shirt', 'inner', 'elsewhere'])
    const inner = node('inner', ['scarf'])
    const wardrobe = [outfit, node('overalls'), node('shirt', [], ['he', 'she']), inner, node('scarf', [], ['she'])]
    const { pieces, changing } = pronounGuidancePieces([outfit], wardrobe, { op: 'add', subject: 'she' })
    expect(pieces.map((p) => p.id)).toEqual(['overalls', 'shirt', 'inner', 'scarf'])
    expect(changing.map((p) => p.id)).toEqual(['overalls', 'inner'])
  })

  it('a leaf has no pieces', () => {
    const leaf = node('leaf')
    expect(pronounGuidancePieces([leaf], [leaf], { op: 'clear' })).toEqual({ pieces: [], changing: [] })
  })
})
