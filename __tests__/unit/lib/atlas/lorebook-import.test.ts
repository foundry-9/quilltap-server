/**
 * @jest-environment node
 *
 * Lorebooks into the Atlas (`lib/atlas/lorebook-import.ts`), end to end over
 * the in-memory store: a SillyTavern World Info file and a card's
 * `character_book` both land as Atlas entries through the one batch create,
 * a second import files nothing twice, a disabled entry lands archived, and a
 * tier exports back to World Info.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/repositories/factory', () => require('@/__tests__/helpers/inventory-fake-store').factoryModule())
jest.mock('@/lib/mount-index/database-store', () => require('@/__tests__/helpers/inventory-fake-store').databaseStoreModule())
jest.mock('@/lib/mount-index/folder-paths', () => require('@/__tests__/helpers/inventory-fake-store').folderPathsModule())
jest.mock('@/lib/instance-settings', () => require('@/__tests__/helpers/inventory-fake-store').instanceSettingsModule())
jest.mock('@/lib/mount-index/tiered-mount-pool', () => require('@/__tests__/helpers/inventory-fake-store').tieredPoolModule())
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({ ensureOwnerOfficialStore: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/atlas/item-images', () => ({ cleanupAtlasEntryImages: jest.fn(async () => undefined) }))

import worldInfo from '@/__tests__/fixtures/sillytavern/world-info-gloamreach.json'
import card from '@/__tests__/fixtures/sillytavern/card-with-lorebook.json'
import { GENERAL_MP, addCharacter, getFakeRepos, pathsIn, resetStore } from '@/__tests__/helpers/inventory-fake-store'
import { exportSTCharacter } from '@/lib/sillytavern/character'
import { publishRealtime } from '@/lib/realtime/bus'
import { resolveAtlasLocation, type AtlasLocation } from '@/lib/atlas/location'
import { createAtlasEntries, createAtlasEntry } from '@/lib/atlas/item-mutations'
import { AtlasNameTakenError } from '@/lib/atlas/errors'
import { cardLorebookOf, characterCardAtlasEntries, exportAtlasLorebook, importLorebookIntoAtlas } from '@/lib/atlas/lorebook-import'
import { parseLorebook } from '@/lib/sillytavern/lorebook'

let general: AtlasLocation

beforeEach(async () => {
  resetStore()
  jest.clearAllMocks()
  general = (await resolveAtlasLocation('general', null, getFakeRepos() as never)) as AtlasLocation
})

describe('createAtlasEntries', () => {
  it('lands a batch in one write; a clash is refused alone and the rest land', async () => {
    await createAtlasEntry(general, { name: 'Lighthouse', aliases: [], metadata: {} } as never)
    jest.clearAllMocks()
    const result = await createAtlasEntries(general, [
      { body: { name: 'Kettle', aliases: ['pot'], metadata: {} } as never },
      { body: { name: 'lighthouse', aliases: [], metadata: {} } as never },
      { body: { name: 'Kettle', aliases: [], metadata: {} } as never },
      { body: { name: 'Lighthouse', aliases: [], metadata: {} } as never, archived: true },
    ])
    expect(result.created.map((r) => r.name)).toEqual(['Kettle', 'Lighthouse'])
    expect(result.created[1].archivedAt).not.toBeNull()
    expect(result.refused.map((r) => r.index)).toEqual([1, 2])
    expect(result.refused.every((r) => r.error instanceof AtlasNameTakenError)).toBe(true)
    expect(publishRealtime).toHaveBeenCalledTimes(1)
  })

  it('publishes nothing when every entry is refused', async () => {
    await createAtlasEntry(general, { name: 'Lighthouse', aliases: [], metadata: {} } as never)
    jest.clearAllMocks()
    const result = await createAtlasEntries(general, [{ body: { name: 'LIGHTHOUSE', aliases: [], metadata: {} } as never }])
    expect(result.created).toEqual([])
    expect(publishRealtime).not.toHaveBeenCalled()
  })
})

describe('importLorebookIntoAtlas', () => {
  it('files a World Info file in a folder named after it', async () => {
    const result = await importLorebookIntoAtlas(general, parseLorebook(worldInfo), { bookName: 'Gloamreach' })
    expect(result.folder).toBe('Gloamreach')
    expect(result.created).toBe(6)
    expect(result.archived).toBe(1)
    expect(result.skipped).toEqual([{ sourceId: '5', label: 'Empty note', reason: 'no-content' }])
    expect(result.alwaysOn).toBe(1)

    const entries = await general.readEntries(true)
    expect(entries).toHaveLength(6)
    expect(entries.every((e) => e.folder === 'Gloamreach')).toBe(true)
    const lighthouse = entries.find((e) => e.name === 'The Brass Lighthouse')!
    expect(lighthouse.aliases).toEqual(['Brass Lighthouse', 'lighthouse', 'the Beacon'])
    expect(lighthouse.knowledge).toContain('riveted brass')
    expect(entries.find((e) => e.name === 'Saltmarsh Road')!.archivedAt).not.toBeNull()
    expect(entries.find((e) => e.name === 'World overview')!.alwaysOn).toBe(true)
    expect(entries.find((e) => e.name === 'The Hollow Bell')!.alwaysOn).toBe(false)
    expect(pathsIn(GENERAL_MP)).toContain('Atlas/Gloamreach/The Brass Lighthouse.md')
  })

  it('files nothing twice when the same book is imported again', async () => {
    await importLorebookIntoAtlas(general, parseLorebook(worldInfo), { bookName: 'Gloamreach' })
    const again = await importLorebookIntoAtlas(general, parseLorebook(worldInfo), { bookName: 'Gloamreach' })
    expect(again.created).toBe(0)
    expect(again.skipped.filter((s) => s.reason === 'name-taken')).toHaveLength(6)
    expect(await general.readEntries(true)).toHaveLength(6)
  })

  it('files at the top level when asked, and keeps an operator folder choice', async () => {
    const top = await importLorebookIntoAtlas(general, parseLorebook(card), { folder: '' })
    expect(top.folder).toBe('')
    resetStore()
    general = (await resolveAtlasLocation('general', null, getFakeRepos() as never)) as AtlasLocation
    const nested = await importLorebookIntoAtlas(general, parseLorebook(card), { folder: 'Harbour/Lore' })
    expect(nested.folder).toBe('Harbour/Lore')
    expect((await general.readEntries(true)).every((e) => e.folder === 'Harbour/Lore')).toBe(true)
  })
})

describe('cardLorebookOf', () => {
  it('reads the book a card kept in sillyTavernData', () => {
    const book = cardLorebookOf({ name: 'Mirabel Quayle', sillyTavernData: card.data })
    expect(book?.format).toBe('character-book')
    expect(book?.entries).toHaveLength(3)
  })

  it('answers null for no data, no book, or an empty book', () => {
    expect(cardLorebookOf({ name: 'A', sillyTavernData: null })).toBeNull()
    expect(cardLorebookOf({ name: 'A', sillyTavernData: { name: 'A' } })).toBeNull()
    expect(cardLorebookOf({ name: 'A', sillyTavernData: { name: 'A', character_book: { entries: [] } } })).toBeNull()
  })

  it('a card book lands as Atlas entries, disabled ones archived', async () => {
    const book = cardLorebookOf({ name: 'Mirabel Quayle', sillyTavernData: card.data })!
    const result = await importLorebookIntoAtlas(general, book)
    expect(result.folder).toBe("Mirabel's Harbour")
    expect(result.names).toEqual(['Tide Tables', 'harbour bell', 'Province'])
    expect(result.archived).toBe(1)
  })
})

describe('exportAtlasLorebook', () => {
  it('exports a tier (or one folder) as World Info that reads back the same', async () => {
    await importLorebookIntoAtlas(general, parseLorebook(worldInfo), { bookName: 'Gloamreach' })
    await createAtlasEntry(general, { name: 'Copper Kettle', aliases: ['kettle'], knowledge: 'It whistles.', metadata: {}, folder: 'Kitchen' } as never)

    const folderOnly = await exportAtlasLorebook(general, { folder: 'gloamreach', includeArchived: true })
    expect(folderOnly.fileName).toBe('gloamreach.json')
    expect(folderOnly.count).toBe(6)
    const reread = parseLorebook(JSON.parse(JSON.stringify(folderOnly.lorebook)))
    expect(reread.entries.map((e) => e.title).sort()).toEqual(
      ['Order of the Wick', 'Saltmarsh Road', 'The Brass Lighthouse', 'The Brass Lighthouse (2)', 'The Hollow Bell', 'World overview'].sort(),
    )
    expect(reread.entries.find((e) => e.title === 'Saltmarsh Road')!.enabled).toBe(false)
    expect(reread.entries.find((e) => e.title === 'World overview')!.constant).toBe(true)

    const live = await exportAtlasLorebook(general)
    expect(live.count).toBe(6)
    expect(live.fileName).toBe('Quilltap General.json')
  })
})

describe('characterCardAtlasEntries and the card export', () => {
  it('rebuilds the card book from the character\'s own tier only', async () => {
    addCharacter('c-m', 'Mirabel Quayle')
    const own = (await resolveAtlasLocation('character', 'c-m', getFakeRepos() as never, { ensure: true })) as AtlasLocation
    await importLorebookIntoAtlas(own, cardLorebookOf({ name: 'Mirabel Quayle', sillyTavernData: card.data })!)
    // An entry on General is not the character's lorebook.
    await createAtlasEntry(general, { name: 'Lighthouse', aliases: [], knowledge: 'Shared.', metadata: {} } as never)
    const tide = (await own.readEntries()).find((e) => e.name === 'Tide Tables')!
    await own.update(tide.id, { knowledge: 'Corrected this spring.' })

    const entries = await characterCardAtlasEntries(getFakeRepos() as never, 'c-m')
    expect(entries.map((e) => e.name)).toEqual(['harbour bell', 'Province', 'Tide Tables'])

    const exported = exportSTCharacter({ name: 'Mirabel Quayle', sillyTavernData: card.data }, { atlasEntries: entries })
    const book = exported.data.character_book!
    expect(book.entries.map((e) => [e.comment, e.content, e.enabled, e.constant])).toEqual([
      ['Tide Tables', 'Corrected this spring.', true, false],
      ['harbour bell', 'The harbour bell is rung in fog, twice a minute.', false, false],
      ['Province', 'Mirabel was born in Gloamreach and has never left it.', true, true],
    ])
  })

  it('answers no entries for a character with an empty tier, so the stored book stays', async () => {
    addCharacter('c-n', 'Nobody')
    expect(await characterCardAtlasEntries(getFakeRepos() as never, 'c-n')).toEqual([])
    const exported = exportSTCharacter({ name: 'Mirabel Quayle', sillyTavernData: card.data }, { atlasEntries: [] })
    expect(exported.data.character_book).toEqual(card.data.character_book)
  })
})
