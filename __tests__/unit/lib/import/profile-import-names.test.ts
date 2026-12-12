/**
 * Imported profiles claim a free name (refactor 4.17 profile kernel, Phase 8).
 *
 * Profile names are unique within each kind, ignoring capitals and
 * surrounding spaces, and a unique index on each table backs the rule. An
 * import that brought a name already used here would fail on that index, so
 * every kind claims a free one, as connection profiles already did:
 *
 *   - a created row whose name is taken (in any case) gets " (2)", " (3)" …;
 *   - two bundle rows of one name do not take the same one;
 *   - the duplicate strategy's "(imported)" name is claimed the same way;
 *   - an overwrite keeps its own name, and takes a free one when the incoming
 *     name belongs to another row.
 */

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))
jest.mock('@/lib/logger', () => ({
  logger: { child: jest.fn().mockReturnValue({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
}))

import {
  importConnectionProfiles,
  importImageProfiles,
  importEmbeddingProfiles,
} from '@/lib/import/quilltap-import/import-profiles'
import { createIdMappingState, type ImportOptions } from '@/lib/import/quilltap-import/types'
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks'
import type { ConflictStrategy } from '@/lib/backup/insert-policy'

const STAMP = '2026-01-01T00:00:00.000Z'

type Row = { id: string; name: string; isDefault: boolean } & Record<string, unknown>

/** A profile table in memory: the four methods the importers call. */
function fakeTable(seed: Row[]) {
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
      const row = { isDefault: false, ...data, id: options?.id ?? `minted-${++minted}` } as Row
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

const profile = (id: string, name: string): Row => ({
  id,
  name,
  provider: 'OPENAI',
  modelName: 'm',
  apiKeyId: null,
  baseUrl: null,
  isDefault: false,
  tags: [],
  createdAt: STAMP,
  updatedAt: STAMP,
})

const KINDS = [
  { kind: 'connection', repoKey: 'connections', run: importConnectionProfiles },
  { kind: 'image', repoKey: 'imageProfiles', run: importImageProfiles },
  { kind: 'embedding', repoKey: 'embeddingProfiles', run: importEmbeddingProfiles },
] as const

async function runImport(
  k: (typeof KINDS)[number],
  table: ReturnType<typeof fakeTable>,
  bundle: Row[],
  conflictStrategy: ConflictStrategy,
) {
  const repos = plainRepositoryMocks({}, { [k.repoKey]: table }) as never
  const warnings: string[] = []
  const options: ImportOptions = { conflictStrategy, includeMemories: false, includeRelatedEntities: true }
  await (k.run as (...args: unknown[]) => Promise<unknown>)(bundle, options, createIdMappingState(), repos, warnings)
  expect(warnings).toEqual([])
}

const nameOf = (table: ReturnType<typeof fakeTable>, id: string) => table.rows.find((r) => r.id === id)?.name

describe.each(KINDS)('importing $kind profiles: names', (k) => {
  it('a taken name, in any case, is numbered; two bundle rows of one name do not share it', async () => {
    const table = fakeTable([profile('local', 'Flux')])
    await runImport(k, table, [profile('in-1', 'flux'), profile('in-2', ' FLUX ')], 'skip')

    expect(nameOf(table, 'local')).toBe('Flux')
    // Created under fresh ids, in bundle order.
    expect(table.rows.filter((r) => r.id !== 'local').map((r) => r.name)).toEqual(['flux (2)', 'FLUX (3)'])
  })

  it('the duplicate strategy claims a free "(imported)" name', async () => {
    const table = fakeTable([profile('local', 'Flux'), profile('local-2', 'Flux (imported)')])
    await runImport(k, table, [profile('local', 'Flux')], 'duplicate')

    const created = table.rows.filter((r) => !['local', 'local-2'].includes(r.id))
    expect(created.map((r) => r.name)).toEqual(['Flux (imported) (2)'])
  })

  it('an overwrite keeps its own name, and takes a free one when the name belongs to another row', async () => {
    const table = fakeTable([profile('local', 'Flux'), profile('other', 'Daguerre')])
    await runImport(k, table, [profile('local', 'FLUX'), profile('other', 'flux')], 'overwrite')

    expect(nameOf(table, 'local')).toBe('FLUX')
    expect(nameOf(table, 'other')).toBe('flux (2)')
  })
})
