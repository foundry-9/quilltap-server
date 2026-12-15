/**
 * The Almanack's content-problems check.
 *
 * Each finding must come from the detector the acting code uses, so the tests
 * feed the real detectors (`readStateJsonBody`, `indexWardrobeItemsBySlug`,
 * `isWardrobeItemDocument`, `isCorePacketOverBudget`) and mock only the reads
 * beneath them. Also pinned: a clean instance yields nothing, and one check
 * (or one store) failing never takes the others down.
 */

import {
  checkCorePackets,
  checkStateFiles,
  checkWardrobes,
  collectContentProblems,
} from '@/lib/tools/almanack/phase4-content-problems'
import { indexWardrobeItemsBySlug } from '@/lib/wardrobe/vault-readers'
import { isCorePacketOverBudget } from '@/lib/services/aurora-notifications/core-whisper'
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'

// Uses global jest (not @jest/globals) for proper SWC mock hoisting

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}))

jest.mock('@/lib/tools/almanack/db', () => ({
  mainRows: jest.fn(),
  mountRows: jest.fn(),
  isMountIndexAvailable: jest.fn(() => true),
  inClause: jest.requireActual('@/lib/tools/almanack/db').inClause,
}))

const mockDocs = {
  findManyByMountPointsAndPath: jest.fn(),
  findManyByMountPointsInFolder: jest.fn(),
}
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({ docMountDocuments: mockDocs })),
}))

jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(async () => 'mount-general'),
  getInstanceSettings: jest.fn(async () => ({ coreWhisper: { packetTokenBudget: 1000 } })),
}))

jest.mock('@/lib/wardrobe/vault-readers', () => ({
  ...jest.requireActual('@/lib/wardrobe/vault-readers'),
  readCharacterVaultWardrobe: jest.fn(),
}))

jest.mock('@/lib/services/aurora-notifications/core-whisper', () => ({
  ...jest.requireActual('@/lib/services/aurora-notifications/core-whisper'),
  assembleCorePacket: jest.fn(),
}))

import { mainRows, mountRows, isMountIndexAvailable } from '@/lib/tools/almanack/db'
import { readCharacterVaultWardrobe } from '@/lib/wardrobe/vault-readers'
import { assembleCorePacket } from '@/lib/services/aurora-notifications/core-whisper'

const mockMainRows = mainRows as jest.MockedFunction<typeof mainRows>
const mockMountRows = mountRows as jest.MockedFunction<typeof mountRows>
const mockAvailable = isMountIndexAvailable as jest.MockedFunction<typeof isMountIndexAvailable>
const mockReadWardrobe = readCharacterVaultWardrobe as jest.MockedFunction<typeof readCharacterVaultWardrobe>
const mockAssemble = assembleCorePacket as jest.MockedFunction<typeof assembleCorePacket>

const STORE_NAMES: Record<string, string> = {
  'mount-project': 'Lighthouse Project Store',
  'mount-group': 'The Clockwork Club',
  'mount-general': 'Quilltap General',
  'mount-vault': 'Marigold Pennywhistle Vault',
}

function item(id: string, title: string): WardrobeItem {
  return { id, title } as unknown as WardrobeItem
}

function doc(mountPointId: string, relativePath: string, content: string) {
  return { mountPointId, relativePath, content }
}

/** Route a main-DB query by a distinctive fragment. */
function setupMain(options: { characters?: Array<{ id: string; name: string; vaultId: string | null }> } = {}) {
  mockMainRows.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM "projects"')) return [{ id: 'mount-project' }] as never
    if (sql.includes('FROM "groups"')) return [{ id: 'mount-group' }] as never
    if (sql.includes('"name"') && sql.includes('FROM "characters"')) {
      return (options.characters ?? []) as never
    }
    if (sql.includes('FROM "characters"')) return [{ id: 'mount-vault' }] as never
    return [] as never
  })
  mockMountRows.mockImplementation(((_sql: string, params: unknown[] = []) =>
    (params as string[]).map(id => ({ id, name: STORE_NAMES[id] ?? null }))) as never)
}

beforeEach(() => {
  jest.clearAllMocks()
  mockAvailable.mockReturnValue(true)
  mockDocs.findManyByMountPointsAndPath.mockResolvedValue([])
  mockDocs.findManyByMountPointsInFolder.mockResolvedValue([])
  mockReadWardrobe.mockResolvedValue(null)
  mockAssemble.mockResolvedValue(null)
  setupMain()
})

describe('detectors shared with the acting code', () => {
  it('indexWardrobeItemsBySlug: the first item holds a slug, a later one clashes', () => {
    const first = item('a', 'Blue Coat')
    const second = item('b', 'blue coat')
    const { itemBySlug, clashes } = indexWardrobeItemsBySlug([first, second, item('c', 'Hat')])
    expect(itemBySlug.get('blue-coat')).toBe(first)
    expect(clashes).toEqual([{ slug: 'blue-coat', item: second, heldBy: first }])
  })

  it('indexWardrobeItemsBySlug: distinct titles clash with nothing', () => {
    expect(indexWardrobeItemsBySlug([item('a', 'Coat'), item('b', 'Hat')]).clashes).toEqual([])
  })

  it('isCorePacketOverBudget: strictly above the budget', () => {
    expect(isCorePacketOverBudget(1001, 1000)).toBe(true)
    expect(isCorePacketOverBudget(1000, 1000)).toBe(false)
  })
})

describe('checkStateFiles', () => {
  it('lists an unparseable and a non-object state.json with their stores', async () => {
    mockDocs.findManyByMountPointsAndPath.mockImplementation(async (ids: string[]) => {
      if (ids.includes('mount-group')) return [doc('mount-group', 'state.json', '{ weather: "fog" }')]
      if (ids.includes('mount-general')) return [doc('mount-general', 'state.json', '[1, 2]')]
      return [doc('mount-project', 'state.json', '{"weather":"fog"}')]
    })

    const { problems, failed } = await checkStateFiles()

    expect(failed).toEqual([])
    expect(problems).toHaveLength(2)
    expect(problems).toContainEqual(
      expect.objectContaining({ kind: 'state-json-unparseable', store: 'The Clockwork Club', subject: 'state.json' }),
    )
    expect(problems).toContainEqual({
      kind: 'state-json-not-object',
      store: 'Quilltap General',
      subject: 'state.json',
      detail: 'holds an array',
    })
  })

  it('finds nothing in clean stores', async () => {
    mockDocs.findManyByMountPointsAndPath.mockImplementation(async (ids: string[]) =>
      ids.map(id => doc(id, 'state.json', '{}')),
    )
    expect(await checkStateFiles()).toEqual({ problems: [], failed: [] })
  })

  it('a tier whose read throws is named, and the other tiers are still checked', async () => {
    mockDocs.findManyByMountPointsAndPath.mockImplementation(async (ids: string[]) => {
      if (ids.includes('mount-project')) throw new Error('disk on fire')
      if (ids.includes('mount-group')) return [doc('mount-group', 'state.json', '{ oops')]
      return []
    })
    const { problems, failed } = await checkStateFiles()
    expect(failed).toEqual(['project state.json files'])
    expect(problems.map(p => p.store)).toEqual(['The Clockwork Club'])
  })
})

describe('checkWardrobes', () => {
  it('lists a note without types, a duplicate-id file and a slug clash', async () => {
    mockDocs.findManyByMountPointsInFolder.mockImplementation(async ([id]: string[]) =>
      id === 'mount-vault'
        ? [
            doc(id, 'Wardrobe/Blue Coat.md', '---\ntitle: Blue Coat\ntypes: [top]\n---\n'),
            doc(id, 'Wardrobe/notes on hats.md', '# Notes on hats\n\nNothing here is a garment.'),
            doc(id, 'Wardrobe/instructions.md', 'Dress for the weather.'),
          ]
        : [],
    )
    const first = item('id-1', 'Blue Coat')
    const second = item('id-2', 'Blue coat')
    mockReadWardrobe.mockResolvedValue({
      items: [first, second],
      duplicatePaths: new Set(['Wardrobe/Blue Coat copy.md']),
      duplicates: [{ path: 'Wardrobe/Blue Coat copy.md', keptPath: 'Wardrobe/Blue Coat.md', itemId: 'id-1' }],
      pathById: new Map([
        ['id-1', 'Wardrobe/Blue Coat.md'],
        ['id-2', 'Wardrobe/Winter/Blue coat.md'],
      ]),
    })

    const { problems, failed } = await checkWardrobes('user-1')

    expect(failed).toEqual([])
    const kinds = problems.map(p => `${p.kind}:${p.subject}`)
    expect(kinds).toEqual([
      'wardrobe-file-without-types:Wardrobe/notes on hats.md',
      'wardrobe-duplicate-id:Wardrobe/Blue Coat copy.md',
      'wardrobe-slug-clash:Blue coat (Wardrobe/Winter/Blue coat.md)',
    ])
    expect(problems.every(p => p.store === 'Marigold Pennywhistle Vault')).toBe(true)
    // The instructions file is dressing guidance, never reported as a note.
    expect(kinds.join()).not.toContain('instructions.md')
  })

  it('finds nothing in a clean Wardrobe', async () => {
    mockDocs.findManyByMountPointsInFolder.mockImplementation(async ([id]: string[]) =>
      id === 'mount-vault' ? [doc(id, 'Wardrobe/Hat.md', '---\ntypes: [accessories]\n---\n')] : [],
    )
    mockReadWardrobe.mockResolvedValue({ items: [item('h', 'Hat')], duplicates: [], pathById: new Map() })
    expect(await checkWardrobes('user-1')).toEqual({ problems: [], failed: [] })
  })

  it('a store whose read throws is named, and the next store is still checked', async () => {
    mockDocs.findManyByMountPointsInFolder.mockImplementation(async ([id]: string[]) => {
      if (id === 'mount-vault') throw new Error('locked')
      if (id === 'mount-group') return [doc(id, 'Wardrobe/scribbles.md', 'no frontmatter')]
      return []
    })
    const { problems, failed } = await checkWardrobes('user-1')
    expect(failed).toEqual(['Wardrobe in store mount-vault'])
    expect(problems).toEqual([
      { kind: 'wardrobe-file-without-types', store: 'The Clockwork Club', subject: 'Wardrobe/scribbles.md', detail: '' },
    ])
  })
})

describe('checkCorePackets', () => {
  const characters = [
    { id: 'c1', name: 'Marigold Pennywhistle', vaultId: 'mount-vault' },
    { id: 'c2', name: 'Barnaby Tock', vaultId: null },
  ]

  it('lists a character whose packet is over the budget from the instance settings', async () => {
    setupMain({ characters })
    mockAssemble.mockImplementation(async (id: string) =>
      id === 'c1'
        ? { files: [{ path: 'Core/a.md', body: 'x' }, { path: 'Core/b.md', body: 'y' }], approxTokens: 1500 }
        : { files: [{ path: 'Core/a.md', body: 'x' }], approxTokens: 200 },
    )

    const { problems, failed } = await checkCorePackets('user-1')

    expect(failed).toEqual([])
    // The budget is the resolved instance setting, passed to the packet's own assembler.
    expect(mockAssemble).toHaveBeenCalledWith('c1', 1000)
    expect(problems).toEqual([
      {
        kind: 'core-packet-over-budget',
        store: 'Marigold Pennywhistle Vault',
        subject: 'Marigold Pennywhistle',
        detail: 'about 1,500 tokens against a budget of 1,000, from 2 Core files',
      },
    ])
  })

  it('finds nothing when every packet fits or there is none', async () => {
    setupMain({ characters })
    mockAssemble.mockImplementation(async (id: string) =>
      id === 'c1' ? { files: [{ path: 'Core/a.md', body: 'x' }], approxTokens: 1000 } : null,
    )
    expect(await checkCorePackets('user-1')).toEqual({ problems: [], failed: [] })
  })

  it('a character whose check throws is named, and the next is still checked', async () => {
    setupMain({ characters: [characters[1], characters[0]] })
    mockAssemble.mockImplementation(async (id: string) => {
      if (id === 'c2') throw new Error('boom')
      return { files: [{ path: 'Core/a.md', body: 'x' }], approxTokens: 5000 }
    })
    const { problems, failed } = await checkCorePackets('user-1')
    expect(failed).toEqual(['Core packet for Barnaby Tock'])
    expect(problems.map(p => p.subject)).toEqual(['Marigold Pennywhistle'])
  })
})

describe('collectContentProblems', () => {
  it('reports nothing checked when the mount index is down', async () => {
    mockAvailable.mockReturnValue(false)
    expect(await collectContentProblems('user-1')).toEqual({ checked: false, problems: [], failedChecks: [] })
  })

  it('a clean instance yields an empty, checked section', async () => {
    expect(await collectContentProblems('user-1')).toEqual({ checked: true, problems: [], failedChecks: [] })
  })

  it('a whole check failing does not abort the others', async () => {
    setupMain({ characters: [{ id: 'c1', name: 'Marigold Pennywhistle', vaultId: 'mount-vault' }] })
    // The Core check dies before reaching any character.
    const settings = jest.requireMock('@/lib/instance-settings') as { getInstanceSettings: jest.Mock }
    settings.getInstanceSettings.mockRejectedValueOnce(new Error('settings unreadable'))
    mockDocs.findManyByMountPointsAndPath.mockImplementation(async (ids: string[]) =>
      ids.includes('mount-group') ? [doc('mount-group', 'state.json', '{ weather: fog }')] : [],
    )

    const result = await collectContentProblems('user-1')

    expect(result.checked).toBe(true)
    expect(result.failedChecks).toEqual(['Core packets'])
    expect(result.problems.map(p => p.kind)).toEqual(['state-json-unparseable'])
  })
})
