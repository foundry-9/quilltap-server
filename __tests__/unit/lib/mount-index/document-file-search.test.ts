/**
 * Unit tests for lib/mount-index/document-file-search.ts
 *
 * The name-and-path search behind the composer's `#` document menu. The SQL
 * (and so the ordering) lives in the links repository and is exercised against
 * a real database in `doc-mount-search-files-ranked.integration.test.ts`; what
 * these tests pin down is the scope decision (which stores are searched), the
 * limit, and the published address each result carries.
 */

import {
  searchDocumentFiles,
  DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT,
  DOCUMENT_FILE_SEARCH_MAX_LIMIT,
} from '@/lib/mount-index/document-file-search'
import { getRepositories } from '@/lib/repositories/factory'
import { enabledStores } from '../../../helpers/enabled-stores'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>

function store(overrides: Record<string, unknown> = {}) {
  return { id: 'mp-1', name: 'Novel Drafts', enabled: true, storeType: 'documents', mountType: 'database', ...overrides }
}

function match(overrides: Record<string, unknown> = {}) {
  return {
    id: 'link-1',
    fileId: 'file-1',
    mountPointId: 'mp-1',
    relativePath: 'scenes/01-opening.md',
    fileName: '01-opening.md',
    matchRank: 2,
    ...overrides,
  }
}

interface RepoOverrides {
  stores?: unknown[]
  matches?: unknown[]
  characters?: Array<{ id: string; archivedAt: string | null; characterDocumentMountPointId: string }>
  charactersThrow?: boolean
}

function makeRepos(overrides: RepoOverrides = {}) {
  const repos = {
    docMountPoints: {
      ...enabledStores(jest.fn(async () => overrides.stores ?? [store()])),
    },
    docMountFileLinks: {
      searchFilesRanked: jest.fn(async () => overrides.matches ?? []),
    },
    characters: {
      findArchivedVaultIds: jest.fn(async () => {
        if (overrides.charactersThrow) throw new Error('characters table unreadable')
        return (overrides.characters ?? []).flatMap((c) => (c.archivedAt ? [c.characterDocumentMountPointId] : []))
      }),
    },
  }
  mockGetRepositories.mockReturnValue(repos as never)
  return repos
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('searchDocumentFiles — scope', () => {
  it('searches every enabled store, character vaults included', async () => {
    const repos = makeRepos({
      stores: [store(), store({ id: 'mp-vault', name: 'Rosalind Character Vault', storeType: 'character' })],
      characters: [{ id: 'char-1', archivedAt: null, characterDocumentMountPointId: 'mp-vault' }],
    })

    await searchDocumentFiles('scen')

    expect(repos.docMountFileLinks.searchFilesRanked).toHaveBeenCalledWith(
      'scen',
      ['mp-1', 'mp-vault'],
      DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT,
    )
  })

  it('leaves out the vaults of archived characters', async () => {
    const repos = makeRepos({
      stores: [store(), store({ id: 'mp-vault', name: 'Rosalind Character Vault', storeType: 'character' })],
      characters: [
        { id: 'char-1', archivedAt: '2026-06-01T00:00:00.000Z', characterDocumentMountPointId: 'mp-vault' },
      ],
    })

    await searchDocumentFiles('scen')

    expect(repos.docMountFileLinks.searchFilesRanked).toHaveBeenCalledWith('scen', ['mp-1'], expect.any(Number))
  })

  it('fails closed: with the archived vaults unknowable, no character vault is searched', async () => {
    const repos = makeRepos({
      stores: [store(), store({ id: 'mp-vault', name: 'Rosalind Character Vault', storeType: 'character' })],
      charactersThrow: true,
    })

    await searchDocumentFiles('scen')

    expect(repos.docMountFileLinks.searchFilesRanked).toHaveBeenCalledWith('scen', ['mp-1'], expect.any(Number))
  })

  it('narrows to the stores the caller names, never past the enabled ones', async () => {
    const repos = makeRepos({ stores: [store(), store({ id: 'mp-2', name: 'Research' })] })

    await searchDocumentFiles('scen', { mountPointIds: ['mp-2', 'mp-disabled'] })

    expect(repos.docMountFileLinks.searchFilesRanked).toHaveBeenCalledWith('scen', ['mp-2'], expect.any(Number))
  })

  it('finds nothing for an empty query, and asks nothing', async () => {
    const repos = makeRepos()
    expect(await searchDocumentFiles('   ')).toEqual({ results: [] })
    expect(repos.docMountPoints.findEnabled).not.toHaveBeenCalled()
  })

  it('finds nothing when no store is in scope', async () => {
    const repos = makeRepos({ stores: [] })
    expect(await searchDocumentFiles('scen')).toEqual({ results: [] })
    expect(repos.docMountFileLinks.searchFilesRanked).not.toHaveBeenCalled()
  })
})

describe('searchDocumentFiles — limit', () => {
  it('caps the limit at the maximum and floors it at one', async () => {
    const repos = makeRepos()

    await searchDocumentFiles('scen', { limit: 500 })
    expect(repos.docMountFileLinks.searchFilesRanked).toHaveBeenLastCalledWith(
      'scen',
      ['mp-1'],
      DOCUMENT_FILE_SEARCH_MAX_LIMIT,
    )

    await searchDocumentFiles('scen', { limit: 0 })
    expect(repos.docMountFileLinks.searchFilesRanked).toHaveBeenLastCalledWith('scen', ['mp-1'], 1)
  })
})

describe('searchDocumentFiles — results', () => {
  it('keeps the repository\'s order and gives each result its published address', async () => {
    makeRepos({
      matches: [
        match({ id: 'link-a', fileId: 'file-a', relativePath: 'scen.md', fileName: 'scen.md', matchRank: 0 }),
        match({ id: 'link-b', fileId: 'file-b' }),
      ],
    })

    const { results } = await searchDocumentFiles('scen')

    expect(results).toEqual([
      {
        mountPointId: 'mp-1',
        mountPointName: 'Novel Drafts',
        fileId: 'file-a',
        linkId: 'link-a',
        fileName: 'scen.md',
        relativePath: 'scen.md',
        uri: 'qtap://Novel%20Drafts/scen.md',
      },
      {
        mountPointId: 'mp-1',
        mountPointName: 'Novel Drafts',
        fileId: 'file-b',
        linkId: 'link-b',
        fileName: '01-opening.md',
        relativePath: 'scenes/01-opening.md',
        uri: 'qtap://Novel%20Drafts/scenes/01-opening.md',
      },
    ])
  })

  it('addresses a store by its UUID when two enabled stores share a name', async () => {
    makeRepos({
      stores: [store({ id: 'mp-1', name: 'Notes' }), store({ id: 'mp-2', name: 'notes' })],
      matches: [match({ mountPointId: 'mp-2', relativePath: 'a.md', fileName: 'a.md' })],
    })

    const { results: [result] } = await searchDocumentFiles('a')

    expect(result.uri).toBe('qtap://mp-2/a.md')
  })
})
