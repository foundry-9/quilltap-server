/**
 * Import and key association for the three profile kinds (refactor 4.17
 * profile kernel, §5.12, Phase 10): one loop each, in `lib/profiles/transfer.ts`.
 *
 * Most of these cases were written against the three importers and the six
 * association loops before they became one, and pin what each answered then:
 *
 *  - **Import.** A created row carries the bundle's fields without id, owner,
 *    timestamps or key, under the incoming id only when ids are preserved; a
 *    skip writes nothing and maps the incoming id to the row that exists; an
 *    overwrite patches in place without the key; connection profiles have the
 *    columns an older bundle predates seeded, the other kinds do not; a row
 *    that fails to seed is named in a warning and skipped, and the rest still
 *    import. (Names, defaults and the duplicate strategy are pinned in
 *    `__tests__/unit/lib/import/profile-import-names.test.ts`,
 *    `profile-import-default.test.ts` and `quilltap-import/insert-policy.test.ts`.)
 *  - **Key association.** A profile is offered a key when its provider needs
 *    one and it has none (a key id naming no stored key counts as none); the
 *    all-keys sweep takes the first active stored key of the profile's
 *    provider, the new-key path the first active one among the new keys, in
 *    their order; a key's provider and a profile's are compared with the
 *    catalogue's `isSameProvider` (a legacy name and its current name are one
 *    provider, case ignored; on `HEAD` the comparison was exact); one failing
 *    profile is named in `errors` and the rest continue; a failed read stops
 *    the run with one error and no association.
 *  - **The Courier skip** (§8 decision 14, traced, not reproduced): a Courier
 *    connection profile needs no key whatever its provider says, so neither
 *    path gives it one. This case failed on `HEAD` (both paths attached the key).
 */

jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))
jest.mock('@/lib/llm/connection-profile-legacy-fields', () => {
  const actual = jest.requireActual('@/lib/llm/connection-profile-legacy-fields')
  return { ...actual, seedLegacyConnectionProfileFields: jest.fn(actual.seedLegacyConnectionProfileFields) }
})
jest.mock('@/lib/logger', () => {
  const mockLogger: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  mockLogger.child = jest.fn(() => mockLogger)
  return { logger: mockLogger }
})

import {
  importConnectionProfiles,
  importImageProfiles,
  importEmbeddingProfiles,
} from '@/lib/import/quilltap-import/import-profiles'
import { autoAssociateAllKeys, autoAssociateApiKeys } from '@/lib/api-keys/auto-associate'
import { createIdMappingState, type ImportOptions } from '@/lib/import/quilltap-import/types'
import { seedLegacyConnectionProfileFields } from '@/lib/llm/connection-profile-legacy-fields'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import type { ConflictStrategy } from '@/lib/backup/insert-policy'

const STAMP = '2026-01-01T00:00:00.000Z'

type Row = { id: string; name: string } & Record<string, unknown>

/** A profile table in memory: the methods import and association call. */
function fakeTable(seed: Row[] = []) {
  const rows = seed.map((r) => ({ ...r }))
  let minted = 0
  return {
    rows,
    findAll: jest.fn(async () => rows.map((r) => ({ ...r }))),
    findById: jest.fn(async (id: string) => {
      const row = rows.find((r) => r.id === id)
      return row ? { ...row } : null
    }),
    create: jest.fn(async (data: Record<string, unknown>, options?: { id?: string }) => {
      const row = { ...data, id: options?.id ?? `minted-${++minted}` } as Row
      rows.push(row)
      return { ...row }
    }),
    update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
      const row = rows.find((r) => r.id === id)
      if (!row) return null
      Object.assign(row, patch)
      return { ...row }
    }),
  }
}

// ============================================================================
// Import
// ============================================================================

/** A bundle row as an export writes it: with an owner, timestamps, a key and a default flag. */
const bundled = (id: string, name: string, extra: Record<string, unknown> = {}): Row => ({
  id,
  userId: 'old-owner',
  name,
  provider: 'OPENAI',
  modelName: 'm',
  apiKeyId: 'bundle-key',
  baseUrl: null,
  isDefault: false,
  tags: ['tag-1'],
  createdAt: STAMP,
  updatedAt: STAMP,
  ...extra,
})

const IMPORT_KINDS = [
  { kind: 'connection', noun: 'connection profile', repoKey: 'connections', idMapKey: 'connectionProfiles', run: importConnectionProfiles },
  { kind: 'image', noun: 'image profile', repoKey: 'imageProfiles', idMapKey: 'imageProfiles', run: importImageProfiles },
  { kind: 'embedding', noun: 'embedding profile', repoKey: 'embeddingProfiles', idMapKey: 'embeddingProfiles', run: importEmbeddingProfiles },
] as const

/** The columns import seeds on a connection profile from a bundle that predates them. */
const SEEDED_CONNECTION_COLUMNS = {
  supportsImageUpload: true,
  multiCharacterPrefill: null,
  fallbackProfileId: null,
  allowTierFallback: false,
  maxImagesPerRequest: 4,
  toolResultVerbatimTurns: 3,
  capability: null,
  modelClassSource: null,
}

async function runImport(
  k: (typeof IMPORT_KINDS)[number],
  table: ReturnType<typeof fakeTable>,
  bundle: Row[],
  conflictStrategy: ConflictStrategy,
  preserveIds = false,
) {
  const repos = { [k.repoKey]: table } as never
  const warnings: string[] = []
  const idMaps = createIdMappingState()
  const options: ImportOptions = { conflictStrategy, includeMemories: false, includeRelatedEntities: true, preserveIds }
  const counts = await (k.run as (...args: unknown[]) => Promise<unknown>)(bundle, options, idMaps, repos, warnings)
  return { counts, warnings, idMaps }
}

describe.each(IMPORT_KINDS)('importing $kind profiles', (k) => {
  const seeded = k.kind === 'connection' ? SEEDED_CONNECTION_COLUMNS : {}

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('creates a new row from the bundle fields, without id, owner, timestamps or key, under a fresh id', async () => {
    const table = fakeTable()
    const { counts, warnings, idMaps } = await runImport(k, table, [bundled('in-1', 'Daguerre')], 'skip')

    expect(warnings).toEqual([])
    expect(counts).toEqual({ imported: 1, skipped: 0 })
    expect(table.create).toHaveBeenCalledTimes(1)
    expect(table.create.mock.calls[0]).toEqual([
      {
        name: 'Daguerre',
        provider: 'OPENAI',
        modelName: 'm',
        apiKeyId: null,
        baseUrl: null,
        isDefault: false,
        tags: ['tag-1'],
        ...seeded,
      },
      undefined,
    ])
    expect(idMaps[k.idMapKey].get('in-1')).toBe('minted-1')
    expect(idMaps.writtenRows.has('minted-1')).toBe(true)
  })

  it('creates under the incoming id when ids are preserved', async () => {
    const table = fakeTable()
    const { idMaps } = await runImport(k, table, [bundled('in-1', 'Daguerre')], 'skip', true)

    expect(table.create.mock.calls[0][1]).toEqual({ id: 'in-1' })
    expect(idMaps[k.idMapKey].get('in-1')).toBe('in-1')
  })

  it('skips a row that exists, writes nothing and maps the incoming id to it', async () => {
    const table = fakeTable([bundled('local', 'Daguerre', { apiKeyId: 'local-key' })])
    const { counts, idMaps } = await runImport(k, table, [bundled('local', 'Niépce')], 'skip')

    expect(counts).toEqual({ imported: 0, skipped: 1 })
    expect(table.create).not.toHaveBeenCalled()
    expect(table.update).not.toHaveBeenCalled()
    expect(idMaps[k.idMapKey].get('local')).toBe('local')
    expect(idMaps.writtenRows.has('local')).toBe(false)
  })

  it('overwrites in place with the bundle fields and no key, so the row keeps its own', async () => {
    const table = fakeTable([bundled('local', 'Daguerre', { apiKeyId: 'local-key', isDefault: true })])
    const { counts, idMaps } = await runImport(k, table, [bundled('local', 'Niépce', { modelName: 'm2' })], 'overwrite')

    expect(counts).toEqual({ imported: 1, skipped: 0 })
    expect(table.update.mock.calls).toEqual([
      ['local', { name: 'Niépce', provider: 'OPENAI', modelName: 'm2', baseUrl: null, tags: ['tag-1'], ...seeded }],
    ])
    expect(table.rows[0]).toMatchObject({ apiKeyId: 'local-key', isDefault: true, name: 'Niépce' })
    expect(idMaps[k.idMapKey].get('local')).toBe('local')
    expect(idMaps.writtenRows.has('local')).toBe(true)
  })

  it('names a row whose write fails and imports the rest', async () => {
    const table = fakeTable()
    table.create.mockImplementationOnce(async () => {
      throw new Error('disk full')
    })
    const { counts, warnings } = await runImport(k, table, [bundled('in-1', 'Daguerre'), bundled('in-2', 'Niépce')], 'skip')

    expect(warnings).toEqual([`Failed to import ${k.noun} "Daguerre": disk full`])
    expect(counts).toEqual({ imported: 1, skipped: 0 })
    expect(table.rows.map((r) => r.name)).toEqual(['Niépce'])
  })
})

describe('importing connection profiles: the legacy-field seeding', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('keeps a column the bundle carries', async () => {
    const table = fakeTable()
    await runImport(IMPORT_KINDS[0], table, [bundled('in-1', 'Daguerre', { supportsImageUpload: false, multiCharacterPrefill: true })], 'skip')

    expect(table.create.mock.calls[0][0]).toMatchObject({ supportsImageUpload: false, multiCharacterPrefill: true })
  })

  it('names a row that fails to seed, without reading for it, and imports the rest', async () => {
    jest.mocked(seedLegacyConnectionProfileFields).mockImplementationOnce(() => {
      throw new Error('junk in the provider column')
    })
    const table = fakeTable()
    const { counts, warnings } = await runImport(
      IMPORT_KINDS[0],
      table,
      [bundled('in-1', 'Hand Edited'), bundled('in-2', 'Perfectly Fine')],
      'skip',
    )

    expect(warnings).toEqual(['Failed to import connection profile "Hand Edited": junk in the provider column'])
    expect(counts).toEqual({ imported: 1, skipped: 0 })
    expect(table.findById.mock.calls).toEqual([['in-2']])
    expect(table.rows.map((r) => r.name)).toEqual(['Perfectly Fine'])
  })
})

// ============================================================================
// Key association
// ============================================================================

/** A provider plugin, as far as "needs a key" reads one. */
function fakePlugin(providerName: string, requiresApiKey: boolean, legacyNames?: string[]) {
  return {
    metadata: { providerName, displayName: providerName, ...(legacyNames ? { legacyNames } : {}) },
    config: { requiresApiKey, requiresBaseUrl: false },
    text: { capabilities: { webSearch: false } },
  } as never
}

const key = (id: string, provider: string, label: string, isActive = true) => ({
  id,
  provider,
  label,
  key_value: 'never-read',
  isActive,
  createdAt: STAMP,
  updatedAt: STAMP,
})

const stored = (id: string, name: string, provider: string, extra: Record<string, unknown> = {}): Row => ({
  id,
  name,
  provider,
  apiKeyId: null,
  isDefault: false,
  ...extra,
})

/** Stored keys: the first OpenAI key is inactive. */
const KEYS = [
  key('k-off', 'OPENAI', 'Retired', false),
  key('k-1', 'OPENAI', 'First'),
  key('k-2', 'OPENAI', 'Second'),
  key('k-google', 'GOOGLE', 'Google'),
  key('k-gone-provider', 'NO_SUCH_PLUGIN', 'Orphan'),
  key('k-lower', 'local_ai', 'Lower case'),
]

function wireRepos(tables: {
  connections?: ReturnType<typeof fakeTable>
  imageProfiles?: ReturnType<typeof fakeTable>
  embeddingProfiles?: ReturnType<typeof fakeTable>
  keys?: ReturnType<typeof key>[]
}) {
  const connections = tables.connections ?? fakeTable()
  const imageProfiles = tables.imageProfiles ?? fakeTable()
  const embeddingProfiles = tables.embeddingProfiles ?? fakeTable()
  const getApiKeys = jest.fn(async () => tables.keys ?? KEYS)
  jest.mocked(getRepositories).mockReturnValue({
    connections: { ...connections, getApiKeys },
    imageProfiles,
    embeddingProfiles,
  } as never)
  return { connections, imageProfiles, embeddingProfiles, getApiKeys }
}

const RUNS = [
  { path: 'autoAssociateAllKeys', run: () => autoAssociateAllKeys() },
  { path: 'autoAssociateApiKeys (every key new)', run: () => autoAssociateApiKeys(KEYS.map((k) => k.id)) },
] as const

describe('key association', () => {
  beforeEach(async () => {
    jest.clearAllMocks()
    await providerRegistry.initialize([
      fakePlugin('OPENAI', true),
      fakePlugin('OLLAMA', false),
      fakePlugin('GOOGLE', true, ['GOOGLE_IMAGEN']),
      fakePlugin('LOCAL_AI', true),
    ])
  })

  afterAll(async () => {
    await providerRegistry.initialize([])
  })

  describe.each(RUNS)('$path', ({ run }) => {
    it('gives each kind\'s keyless profile the first active key of its provider, kind by kind', async () => {
      const { connections, imageProfiles, embeddingProfiles } = wireRepos({
        connections: fakeTable([stored('c-1', 'Chat', 'OPENAI')]),
        imageProfiles: fakeTable([stored('i-1', 'Pictures', 'OPENAI')]),
        embeddingProfiles: fakeTable([stored('e-1', 'Index', 'OPENAI')]),
      })

      const result = await run()

      expect(result).toEqual({
        associations: [
          { profileId: 'c-1', profileName: 'Chat', profileType: 'connection', keyId: 'k-1', keyLabel: 'First' },
          { profileId: 'i-1', profileName: 'Pictures', profileType: 'image', keyId: 'k-1', keyLabel: 'First' },
          { profileId: 'e-1', profileName: 'Index', profileType: 'embedding', keyId: 'k-1', keyLabel: 'First' },
        ],
        errors: [],
      })
      expect(connections.update.mock.calls).toEqual([['c-1', { apiKeyId: 'k-1' }]])
      expect(imageProfiles.update.mock.calls).toEqual([['i-1', { apiKeyId: 'k-1' }]])
      expect(embeddingProfiles.update.mock.calls).toEqual([['e-1', { apiKeyId: 'k-1' }]])
      for (const noun of ['connection profile', 'image profile', 'embedding profile']) {
        expect(logger.info).toHaveBeenCalledWith(`Auto-associated ${noun} with API key`, expect.objectContaining({ keyId: 'k-1', keyLabel: 'First' }))
      }
    })

    it('treats a key id that names no stored key as none, and leaves a profile with a stored key alone', async () => {
      const { connections } = wireRepos({
        connections: fakeTable([
          stored('c-gone', 'Dangling', 'OPENAI', { apiKeyId: 'deleted-key' }),
          stored('c-kept', 'Keyed', 'OPENAI', { apiKeyId: 'k-2' }),
        ]),
      })

      const result = await run()

      expect(result.associations.map((a) => [a.profileId, a.keyId])).toEqual([['c-gone', 'k-1']])
      expect(connections.update.mock.calls).toEqual([['c-gone', { apiKeyId: 'k-1' }]])
    })

    it('leaves a profile whose provider needs no key alone, and offers one to a provider no plugin answers to', async () => {
      const { connections } = wireRepos({
        connections: fakeTable([
          stored('c-ollama', 'Local', 'OLLAMA'),
          stored('c-orphan', 'Orphaned', 'NO_SUCH_PLUGIN'),
        ]),
      })

      const result = await run()

      expect(result.associations.map((a) => [a.profileId, a.keyId])).toEqual([['c-orphan', 'k-gone-provider']])
      expect(connections.update).toHaveBeenCalledTimes(1)
    })

    it('offers a key saved for the same provider under a legacy name or another case (exact on HEAD)', async () => {
      // `isSameProvider`, the comparison a profile save and the provider door
      // use: `GOOGLE_IMAGEN` is Google's legacy name, and case is ignored.
      const { connections, imageProfiles } = wireRepos({
        connections: fakeTable([stored('c-case', 'Shouty', 'LOCAL_AI')]),
        imageProfiles: fakeTable([stored('i-legacy', 'Imagen', 'GOOGLE_IMAGEN')]),
      })

      const result = await run()

      expect(result.errors).toEqual([])
      expect(result.associations.map((a) => [a.profileId, a.keyId])).toEqual([
        ['c-case', 'k-lower'],
        ['i-legacy', 'k-google'],
      ])
      expect(connections.update.mock.calls).toEqual([['c-case', { apiKeyId: 'k-lower' }]])
      expect(imageProfiles.update.mock.calls).toEqual([['i-legacy', { apiKeyId: 'k-google' }]])
    })

    it('still offers nothing across providers', async () => {
      wireRepos({
        // The only Google key is not offered to an OpenAI-less store's OpenAI profile, and so on.
        keys: [key('k-google', 'GOOGLE', 'Google')],
        connections: fakeTable([stored('c-1', 'Chat', 'OPENAI'), stored('c-2', 'Local', 'LOCAL_AI')]),
      })

      const result = await run()

      expect(result).toEqual({ associations: [], errors: [] })
    })

    it('names a profile whose write fails and carries on with the rest', async () => {
      const imageProfiles = fakeTable([stored('i-1', 'Broken', 'OPENAI'), stored('i-2', 'Fine', 'OPENAI')])
      imageProfiles.update.mockImplementationOnce(async () => {
        throw new Error('disk full')
      })
      wireRepos({ imageProfiles, embeddingProfiles: fakeTable([stored('e-1', 'Index', 'OPENAI')]) })

      const result = await run()

      expect(result.errors).toEqual(['Failed to auto-associate image profile "Broken": disk full'])
      expect(result.associations.map((a) => a.profileId)).toEqual(['i-2', 'e-1'])
      expect(logger.error).toHaveBeenCalledWith(
        'Failed to auto-associate image profile "Broken": disk full',
        expect.objectContaining({ profileId: 'i-1' }),
        expect.any(Error),
      )
    })

    it('stops with one error and no association when a profile list cannot be read', async () => {
      const embeddingProfiles = fakeTable()
      embeddingProfiles.findAll.mockImplementationOnce(async () => {
        throw new Error('no such table')
      })
      const { connections } = wireRepos({ connections: fakeTable([stored('c-1', 'Chat', 'OPENAI')]), embeddingProfiles })

      const result = await run()

      expect(result).toEqual({ associations: [], errors: ['Failed to auto-associate API keys: no such table'] })
      expect(connections.update).not.toHaveBeenCalled()
    })

    it('gives a Courier connection profile no key, whatever its provider needs (Phase 10)', async () => {
      const { connections } = wireRepos({
        connections: fakeTable([
          stored('c-courier', 'By Hand', 'OPENAI', { transport: 'courier' }),
          stored('c-api', 'By Wire', 'OPENAI', { transport: 'api' }),
        ]),
      })

      const result = await run()

      expect(result.associations.map((a) => a.profileId)).toEqual(['c-api'])
      expect(connections.update.mock.calls).toEqual([['c-api', { apiKeyId: 'k-1' }]])
    })
  })

  describe('autoAssociateAllKeys', () => {
    it('reads no profile when no key is stored', async () => {
      const { connections } = wireRepos({ keys: [], connections: fakeTable([stored('c-1', 'Chat', 'OPENAI')]) })

      expect(await autoAssociateAllKeys()).toEqual({ associations: [], errors: [] })
      expect(connections.findAll).not.toHaveBeenCalled()
    })
  })

  describe('autoAssociateApiKeys', () => {
    it('reads nothing when no key is new', async () => {
      const { getApiKeys } = wireRepos({})

      expect(await autoAssociateApiKeys([])).toEqual({ associations: [], errors: [] })
      expect(getApiKeys).not.toHaveBeenCalled()
    })

    it('offers only the new keys, the first active one in the order given', async () => {
      wireRepos({
        connections: fakeTable([stored('c-1', 'Chat', 'OPENAI')]),
        imageProfiles: fakeTable([stored('i-1', 'Pictures', 'GOOGLE')]),
      })

      const result = await autoAssociateApiKeys(['k-off', 'k-2', 'k-1', 'unknown-id'])

      expect(result).toEqual({
        associations: [{ profileId: 'c-1', profileName: 'Chat', profileType: 'connection', keyId: 'k-2', keyLabel: 'Second' }],
        errors: [],
      })
    })
  })
})
