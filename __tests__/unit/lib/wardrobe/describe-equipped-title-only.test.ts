/**
 * describeEquippedOutfitTitleOnly — the scene-state tracker's "what are they
 * wearing right now" read.
 *
 * Regression: a character with no wardrobe at all (the operator's own
 * character, created bare by first-run profile setup) entered every new chat
 * with empty outfit slots, which `describeOutfit` renders as "completely
 * naked and unadorned". The scene tracker fed that to the cheap LLM as the
 * clothing baseline, and the characters reacted to a naked visitor. A
 * character with nothing it could wear has unspecified clothing, not none.
 */

import { describeEquippedOutfitTitleOnly } from '@/lib/wardrobe/resolve-equipped'
import { buildWearablePool, loadWearablePool } from '@/lib/wardrobe/pool'
import type { EquippedSlots, WardrobeItem, WardrobeItemType } from '@/lib/schemas/wardrobe.types'
import type { RepositoryContainer } from '@/lib/repositories/factory'

jest.mock('@/lib/logger', () => ({
  logger: {
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() })),
  },
}))

jest.mock('@/lib/wardrobe/pool', () => ({
  ...jest.requireActual('@/lib/wardrobe/pool'),
  loadWearablePool: jest.fn(),
}))

const NOW = '2026-01-01T00:00:00.000Z'
const CHAR_ID = 'c1c1c1c1-0000-0000-0000-000000000001'
const repos = {} as Pick<RepositoryContainer, 'wardrobe' | 'projects' | 'chats'>

function makeItem(id: string, title: string, types: WardrobeItemType[]): WardrobeItem {
  return {
    id,
    characterId: CHAR_ID,
    title,
    types,
    componentItemIds: [],
    isDefault: false,
    replace: false,
    folder: '',
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function ownPool(items: WardrobeItem[]) {
  return buildWearablePool(
    CHAR_ID,
    { groupMountPointIds: [], projectMountPointIds: [] },
    {
      own: items.map((i) => ({ ...i, characterId: CHAR_ID, origin: { scope: 'character' as const, id: CHAR_ID, name: '' } })),
      group: [],
      project: [],
      general: [],
    },
  )
}

const emptySlots = (): EquippedSlots => ({ top: [], bottom: [], footwear: [], accessories: [], hair: [] })

const NO_PROJECT = { mountPointIds: [], unread: [] }

describe('describeEquippedOutfitTitleOnly', () => {
  it('leaves clothing unspecified for a character with no wardrobe and nothing worn', async () => {
    jest.mocked(loadWearablePool).mockResolvedValue(ownPool([]))

    const text = await describeEquippedOutfitTitleOnly(repos, CHAR_ID, emptySlots(), NO_PROJECT)

    expect(text).toBe('')
    expect(text).not.toMatch(/naked/)
  })

  it('still says naked when a character with a wardrobe has been undressed', async () => {
    jest.mocked(loadWearablePool).mockResolvedValue(ownPool([makeItem('shirt', 'Linen shirt', ['top'])]))

    const text = await describeEquippedOutfitTitleOnly(repos, CHAR_ID, emptySlots(), NO_PROJECT)

    expect(text).toMatch(/completely naked and unadorned/)
  })

  it('describes what is worn', async () => {
    jest.mocked(loadWearablePool).mockResolvedValue(ownPool([makeItem('shirt', 'Linen shirt', ['top'])]))

    const text = await describeEquippedOutfitTitleOnly(repos, CHAR_ID, { ...emptySlots(), top: ['shirt'] }, NO_PROJECT)

    expect(text).toMatch(/Linen shirt/)
    expect(text).not.toMatch(/completely naked/)
  })
})
