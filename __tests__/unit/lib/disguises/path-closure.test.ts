/**
 * Keeping characters out of `Disguises/` (disguises spec): the link policy is
 * a function of path and content (`policyFor`), and the doc tools' one
 * resolver answers NOT_FOUND to a character for anything under the folder, in
 * every scope, while the operator resolves it as any other path.
 *
 * getRepositories is globally mocked by jest.setup and configured per test.
 */

// ── Subjects ────────────────────────────────────────────────────────────────
import {
  isCharacterCaller,
  isHiddenFromCharacterCaller,
  PathResolutionError,
  resolveDocEditPath,
} from '@/lib/doc-edit/path-resolver'
import { CLOSED_DOCUMENT_POLICY, DEFAULT_DOCUMENT_POLICY, policyFor } from '@/lib/doc-edit/document-policy'
import { CHARACTER_VAULT_CORE_FOLDERS, ownVaultCoreRefusal } from '@/lib/characters/vault/core-guard'

// ── Mocks ───────────────────────────────────────────────────────────────────
import { getRepositories } from '@/lib/repositories/factory'
import { flattenTierPool, resolveTieredMountPool } from '@/lib/mount-index/tiered-mount-pool'
import { enabledStores } from '../../../helpers/enabled-stores'

jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({
  resolveTieredMountPool: jest.fn(),
  flattenTierPool: jest.fn(),
}))

const store = { id: 'store-1', name: 'Shared Store', enabled: true, mountType: 'database', basePath: '' }

function mockStores() {
  jest.mocked(resolveTieredMountPool).mockResolvedValue({} as never)
  jest.mocked(flattenTierPool).mockReturnValue(['store-1'])
  const repos = {
    characters: { findByIdRaw: jest.fn().mockResolvedValue({ id: 'c1', characterDocumentMountPointId: null }) },
    docMountPoints: {
      findById: jest.fn().mockImplementation(async (id: string) => (id === 'store-1' ? store : null)),
      ...enabledStores(jest.fn().mockResolvedValue([store])),
    },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  return repos
}

beforeEach(() => jest.clearAllMocks())

describe('policyFor', () => {
  it('closes every file type under Disguises/, whatever its frontmatter says', () => {
    const open = '---\ncharacter_read: true\nembed: true\n---\nBody'
    expect(policyFor('Disguises/Count Orlov.md', 'markdown', open)).toEqual(CLOSED_DOCUMENT_POLICY)
    expect(policyFor('disguises/Nobility/x.md', 'markdown', 'plain')).toEqual(CLOSED_DOCUMENT_POLICY)
    expect(policyFor('Disguises/images/d1/portrait.webp', 'blob', null)).toEqual(CLOSED_DOCUMENT_POLICY)
    expect(policyFor('Disguises/notes.txt', 'txt', 'hello')).toEqual(CLOSED_DOCUMENT_POLICY)
    expect(policyFor('Disguises/manual.pdf', 'pdf', null)).toEqual(CLOSED_DOCUMENT_POLICY)
  })

  it('is today\'s rule elsewhere: markdown frontmatter, else permissive', () => {
    expect(policyFor('Notes/a.md', 'markdown', '---\ncharacter_read: false\n---\nx')).toEqual({
      embed: false,
      characterRead: false,
      characterWrite: false,
    })
    expect(policyFor('Notes/a.md', 'markdown', '---\nembed: false\n---\nx')).toEqual({
      embed: false,
      characterRead: true,
      characterWrite: true,
    })
    expect(policyFor('Notes/a.md', 'markdown', '# no frontmatter')).toEqual(DEFAULT_DOCUMENT_POLICY)
    expect(policyFor('Notes/a.txt', 'txt', '---\ncharacter_read: false\n---\n')).toEqual(DEFAULT_DOCUMENT_POLICY)
    expect(policyFor('Notes/Disguises/a.md', 'markdown', 'x')).toEqual(DEFAULT_DOCUMENT_POLICY)
    expect(policyFor(null, 'blob', null)).toEqual(DEFAULT_DOCUMENT_POLICY)
  })
})

describe('who is a character caller', () => {
  it('is a context with a character and no operator override', () => {
    expect(isCharacterCaller({ characterId: 'c1' })).toBe(true)
    expect(isCharacterCaller({ characterIds: ['c1', 'c2'] })).toBe(true)
    expect(isCharacterCaller({ characterId: 'c1', operatorOverride: true })).toBe(false)
    expect(isCharacterCaller({})).toBe(false)
    expect(isHiddenFromCharacterCaller('Disguises/x.md', { characterId: 'c1' })).toBe(true)
    expect(isHiddenFromCharacterCaller('Notes/x.md', { characterId: 'c1' })).toBe(false)
    expect(isHiddenFromCharacterCaller('Disguises/x.md', { operatorOverride: true })).toBe(false)
  })
})

describe('resolveDocEditPath', () => {
  it.each([
    ['document_store', 'Disguises/Count Orlov.md'],
    ['document_store', 'Disguises'],
    ['document_store', 'disguises/images/d1/portrait.webp'],
    ['document_store', './Disguises/x.md'],
    ['project', 'Disguises/x.md'],
    ['general', 'Disguises/x.md'],
  ] as const)('answers a character NOT_FOUND for %s %s, before any store is read', async (scope, path) => {
    const repos = mockStores()
    const attempt = resolveDocEditPath(scope, path, { characterId: 'c1', projectId: 'p1', mountPoint: 'store-1' })
    await expect(attempt).rejects.toBeInstanceOf(PathResolutionError)
    await expect(resolveDocEditPath(scope, path, { characterId: 'c1', projectId: 'p1', mountPoint: 'store-1' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: expect.stringMatching(/^File not found: /),
    })
    expect(repos.docMountPoints.findById).not.toHaveBeenCalled()
  })

  it('answers a peer-reading character (characterIds only) NOT_FOUND too', async () => {
    mockStores()
    await expect(
      resolveDocEditPath('document_store', 'Disguises/x.md', { characterIds: ['c2'], projectId: 'p1', mountPoint: 'store-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('resolves the same path for the operator', async () => {
    mockStores()
    const resolved = await resolveDocEditPath('document_store', 'Disguises/Count Orlov.md', {
      characterId: 'c1',
      mountPoint: 'store-1',
      operatorOverride: true,
    })
    expect(resolved).toMatchObject({ mountPointId: 'store-1', relativePath: 'Disguises/Count Orlov.md' })
  })

  it('still resolves a character\'s ordinary path', async () => {
    mockStores()
    const resolved = await resolveDocEditPath('document_store', 'Notes/x.md', { characterId: 'c1', projectId: 'p1', mountPoint: 'store-1' })
    expect(resolved).toMatchObject({ mountPointId: 'store-1', relativePath: 'Notes/x.md' })
  })
})

describe('the own-vault core guard', () => {
  it('counts Disguises as a core folder but never names it in the refusal', () => {
    expect(CHARACTER_VAULT_CORE_FOLDERS).toContain('Disguises')
    expect(ownVaultCoreRefusal('Wardrobe/x.md')).not.toMatch(/disguise/i)
  })
})
