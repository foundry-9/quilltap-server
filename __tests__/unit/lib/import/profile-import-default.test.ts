/**
 * #512: an imported profile never arrives as the default.
 *
 * The instance already has a default of each kind, and the bundle carries a
 * default of its own. Whatever the conflict strategy, the instance ends with
 * exactly one default per kind, and it is the one it had:
 *
 *   - a created row (no clash, or the duplicate strategy) is not a default;
 *   - an overwrite leaves the existing row's `isDefault` as it was, so it can
 *     neither add a second default nor take away the only one.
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

const USER = '11111111-1111-4111-8111-111111111111'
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

const base = (kind: string) => ({
  userId: USER,
  provider: 'OPENAI',
  modelName: `${kind}-model`,
  apiKeyId: null,
  baseUrl: null,
  tags: [],
  createdAt: STAMP,
  updatedAt: STAMP,
})

const KINDS = [
  { kind: 'connection', repoKey: 'connections', run: importConnectionProfiles },
  { kind: 'image', repoKey: 'imageProfiles', run: importImageProfiles },
  { kind: 'embedding', repoKey: 'embeddingProfiles', run: importEmbeddingProfiles },
] as const

function options(conflictStrategy: ConflictStrategy): ImportOptions {
  return { conflictStrategy, includeMemories: false, includeRelatedEntities: true }
}

async function runImport(
  k: (typeof KINDS)[number],
  table: ReturnType<typeof fakeTable>,
  bundle: Row[],
  strategy: ConflictStrategy,
) {
  const repos = plainRepositoryMocks({}, { [k.repoKey]: table }) as never
  const warnings: string[] = []
  await (k.run as (...args: unknown[]) => Promise<unknown>)(
    USER, bundle, options(strategy), createIdMappingState(), repos, warnings,
  )
  expect(warnings).toEqual([])
}

const defaults = (table: ReturnType<typeof fakeTable>) => table.rows.filter((r) => r.isDefault).map((r) => r.id)

describe.each(KINDS)('importing $kind profiles (#512)', (k) => {
  const local = (): Row[] => [
    { ...base(k.kind), id: 'local-default', name: 'Local Default', isDefault: true },
    { ...base(k.kind), id: 'local-other', name: 'Local Other', isDefault: false },
  ]

  it('creates a bundle default as not default; the instance keeps its own', async () => {
    const table = fakeTable(local())
    await runImport(k, table, [{ ...base(k.kind), id: 'bundle-default', name: 'Bundle Default', isDefault: true }], 'skip')

    expect(table.create).toHaveBeenCalledTimes(1)
    expect(table.create.mock.calls[0][0]).toHaveProperty('isDefault', false)
    expect(defaults(table)).toEqual(['local-default'])
  })

  it('duplicates a clashing bundle default as not default', async () => {
    const table = fakeTable(local())
    await runImport(k, table, [{ ...base(k.kind), id: 'local-other', name: 'Local Other', isDefault: true }], 'duplicate')

    expect(table.create).toHaveBeenCalledTimes(1)
    expect(table.create.mock.calls[0][0]).toHaveProperty('isDefault', false)
    expect(defaults(table)).toEqual(['local-default'])
  })

  it('an overwrite with a bundle default does not make a second default', async () => {
    const table = fakeTable(local())
    await runImport(k, table, [{ ...base(k.kind), id: 'local-other', name: 'Local Other', isDefault: true }], 'overwrite')

    expect(table.update).toHaveBeenCalledTimes(1)
    expect(table.update.mock.calls[0][1]).not.toHaveProperty('isDefault')
    expect(defaults(table)).toEqual(['local-default'])
  })

  it('an overwrite of the default with a non-default copy keeps it the default', async () => {
    const table = fakeTable(local())
    await runImport(k, table, [{ ...base(k.kind), id: 'local-default', name: 'Local Default', isDefault: false }], 'overwrite')

    expect(table.update).toHaveBeenCalledTimes(1)
    expect(table.update.mock.calls[0][1]).not.toHaveProperty('isDefault')
    expect(defaults(table)).toEqual(['local-default'])
  })
})
