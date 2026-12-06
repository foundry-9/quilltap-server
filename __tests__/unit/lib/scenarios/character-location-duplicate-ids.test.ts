/**
 * Two files in a character's `Scenarios/` folder may claim one frontmatter
 * `id:` (a Scriptorium copy, a hand edit). The hydrated character separates
 * them: in path order the first keeps the id, each later one takes its own
 * path-derived id (`parseScenarioFilesByPath`). The scenario location used to
 * parse each file alone, so a picker listed two scenarios with one id and a
 * `read(path)` of the second disagreed with the character. It now applies the
 * same separation.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/instance-settings', () => ({ getGeneralMountPointId: jest.fn(async () => null) }))
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn() }))
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({ ensureOwnerOfficialStore: jest.fn() }))
jest.mock('@/lib/mount-index/database-store', () => ({
  writeDatabaseDocument: jest.fn(),
  deleteDatabaseDocument: jest.fn(),
  moveDatabaseDocument: jest.fn(),
  readDatabaseDocument: jest.fn(),
}))

import { resolveScenarioLocation } from '@/lib/scenarios/location'
import { stableUuidFromString } from '@/lib/utils/stable-uuid'
import { makeScenarioStores, type FakeScenarioStores } from '../../../helpers/scenario-stores'

const USER = 'user-1'
const VAULT = '00000000-0000-4000-8000-000000000004'
const SHARED_ID = '11111111-1111-4111-8111-111111111111'

let stores: FakeScenarioStores

function scenarioFile(title: string, body: string): string {
  return `---\nid: ${SHARED_ID}\ntitle: ${title}\n---\n${body}\n`
}

beforeEach(() => {
  stores = makeScenarioStores({
    characters: [
      { id: 'char-1', name: 'Ada', userId: USER, characterDocumentMountPointId: VAULT, defaultScenarioId: null },
    ],
  })
  stores.put(VAULT, 'Scenarios/Tavern.md', scenarioFile('Tavern', 'A tavern at dusk.'))
  stores.put(VAULT, 'Scenarios/Tavern copy.md', scenarioFile('Tavern copy', 'The same tavern, copied.'))
})

describe('a character scenario location with two files claiming one id', () => {
  it('lists them under two ids: the first file keeps it, the later takes its path-derived one', async () => {
    const location = await resolveScenarioLocation('character', 'char-1', stores.repos, USER)
    const { scenarios } = await location!.list()

    const byPath = new Map(scenarios.map((s) => [s.path, s.id]))
    // "Scenarios/Tavern copy.md" sorts before "Scenarios/Tavern.md".
    expect(byPath.get('Scenarios/Tavern copy.md')).toBe(SHARED_ID)
    expect(byPath.get('Scenarios/Tavern.md')).toBe(stableUuidFromString(`scenario:${VAULT}:Scenarios/Tavern.md`))
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(2)
  })

  it('reads the later file under the same separated id the list gives it', async () => {
    const location = await resolveScenarioLocation('character', 'char-1', stores.repos, USER)
    const { scenarios } = await location!.list()
    const listed = scenarios.find((s) => s.path === 'Scenarios/Tavern.md')!

    const read = await location!.read('Scenarios/Tavern.md')

    expect(read?.id).toBe(listed.id)
    expect(read?.id).not.toBe(SHARED_ID)
  })
})
