import { beforeEach, describe, expect, it, jest } from '@jest/globals'

// The slim-row read (`findByIdRaw`): all the pool needs of a character.
const mockFindCharacterById = jest.fn()
// The hydrating read (`findById`), which throws when the character's vault
// cannot be read. The pool must never call it.
const mockHydrateCharacter = jest.fn()
const mockFindProjectMountLinks = jest.fn()
const mockFindChatById = jest.fn()
const mockFindProjectByIdRaw = jest.fn()
const mockFindMountById = jest.fn()
const mockRosterGatedProjectId = jest.fn()
const mockGetGeneralMountPointId = jest.fn()
const mockGetRepositories = jest.fn()
// Group tier mocks
const mockFindMembersByCharacterId = jest.fn()
const mockFindGroupByIdRaw = jest.fn()
const mockFindGroupLinks = jest.fn()
const mockLogger = {
  warn: jest.fn(),
  debug: jest.fn(),
  info: jest.fn(),
  error: jest.fn(),
}

jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: (...args: unknown[]) => mockGetGeneralMountPointId(...args),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => mockGetRepositories(),
}))

jest.mock('@/lib/logger', () => ({
  logger: mockLogger,
}))

jest.mock('@/lib/projects/roster-access', () => ({
  rosterGatedProjectId: (...args: unknown[]) => mockRosterGatedProjectId(...args),
}))

const {
  dedupeTierTriple,
  flattenTierPool,
  resolveTieredMountPool: resolveTieredMountPoolWith,
  resolveProjectMountPointIds,
  resolveProjectMountPointIdsForChat,
  resolveGroupMountPointIdsForCharacter,
  resolveGroupMountsForCharacter,
} = require('@/lib/mount-index/tiered-mount-pool') as typeof import('@/lib/mount-index/tiered-mount-pool')

type PoolArgs = Parameters<typeof resolveTieredMountPoolWith>
/** The walk with today's per-call defaults spelled out: roster open, disabled stores kept. */
const resolveTieredMountPool = (ctx: PoolArgs[0], opts: Partial<PoolArgs[1]> = {}) =>
  resolveTieredMountPoolWith(ctx, { roster: 'open', enabled: 'ignore', ...opts })

describe('tiered-mount-pool', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetRepositories.mockReturnValue({
      characters: { findById: mockHydrateCharacter, findByIdRaw: mockFindCharacterById },
      projectDocMountLinks: { findByProjectId: mockFindProjectMountLinks },
      projects: { findByIdRaw: mockFindProjectByIdRaw },
      docMountPoints: { findById: mockFindMountById },
      chats: { findById: mockFindChatById },
      groupCharacterMembers: { findByCharacterId: mockFindMembersByCharacterId },
      groups: { findByIdRaw: mockFindGroupByIdRaw },
      groupDocMountLinks: { findByGroupId: mockFindGroupLinks },
    })
    mockHydrateCharacter.mockRejectedValue(new Error('Character vault is unreadable'))
    mockFindProjectMountLinks.mockResolvedValue([])
    mockFindProjectByIdRaw.mockResolvedValue(null)
    mockFindMountById.mockImplementation(async (id: unknown) => ({ id, enabled: true }))
    mockRosterGatedProjectId.mockImplementation(async (projectId: unknown) => projectId)
    mockGetGeneralMountPointId.mockResolvedValue(null)
    // Default: the responding character belongs to no groups.
    mockFindMembersByCharacterId.mockResolvedValue([])
    mockFindGroupByIdRaw.mockResolvedValue(null)
    mockFindGroupLinks.mockResolvedValue([])
  })

  describe('dedupeTierTriple', () => {
    it('removes the character vault and global mount from the project list', () => {
      const result = dedupeTierTriple({
        characterMountPointId: 'char',
        projectMountPointIds: ['char', 'p1', 'global', 'p2'],
        globalMountPointId: 'global',
      })
      expect(result).toEqual({
        characterMountPointId: 'char',
        groupMountPointIds: [],
        projectMountPointIds: ['p1', 'p2'],
        globalMountPointId: 'global',
      })
    })

    it('nulls the global mount when it equals the character vault', () => {
      const result = dedupeTierTriple({
        characterMountPointId: 'same',
        projectMountPointIds: [],
        globalMountPointId: 'same',
      })
      expect(result.globalMountPointId).toBeNull()
    })

    it('dedupes repeats within the project list and preserves order', () => {
      const result = dedupeTierTriple({
        characterMountPointId: null,
        projectMountPointIds: ['p2', 'p1', 'p2', 'p1'],
        globalMountPointId: null,
      })
      expect(result.projectMountPointIds).toEqual(['p2', 'p1'])
    })

    it('precedence character > group > project > global: a shared mount lands in the closer tier', () => {
      const result = dedupeTierTriple({
        characterMountPointId: 'char',
        groupMountPointIds: ['char', 'g1', 'g2', 'g1'], // char excluded, g1 deduped
        projectMountPointIds: ['g2', 'p1', 'global'],    // g2 is a group mount → excluded; global excluded
        globalMountPointId: 'global',
      })
      expect(result).toEqual({
        characterMountPointId: 'char',
        groupMountPointIds: ['g1', 'g2'],
        projectMountPointIds: ['p1'],
        globalMountPointId: 'global',
      })
    })

    it('nulls the global mount when it equals a group mount', () => {
      const result = dedupeTierTriple({
        characterMountPointId: null,
        groupMountPointIds: ['shared'],
        projectMountPointIds: [],
        globalMountPointId: 'shared',
      })
      expect(result.globalMountPointId).toBeNull()
      expect(result.groupMountPointIds).toEqual(['shared'])
    })
  })

  describe('flattenTierPool', () => {
    const pool = {
      characterMountPointId: 'char',
      participantMountPointIds: ['part1'],
      groupMountPointIds: ['grp1'],
      projectMountPointIds: ['p1', 'p2'],
      globalMountPointId: 'global',
    }

    it('all scope unions character + group + project + global (no participants by default)', () => {
      expect(flattenTierPool(pool)).toEqual(['char', 'grp1', 'p1', 'p2', 'global'])
    })

    it('all scope folds in participants when requested', () => {
      expect(flattenTierPool(pool, { includeParticipants: true })).toEqual([
        'char', 'part1', 'grp1', 'p1', 'p2', 'global',
      ])
    })

    it('character scope yields only the character vault (not group)', () => {
      expect(flattenTierPool(pool, { scope: 'character' })).toEqual(['char'])
    })

    it('group scope yields only the group stores', () => {
      expect(flattenTierPool(pool, { scope: 'group' })).toEqual(['grp1'])
    })

    it('project scope yields only project stores (not group)', () => {
      expect(flattenTierPool(pool, { scope: 'project' })).toEqual(['p1', 'p2'])
    })
  })

  describe('resolveTieredMountPool', () => {
    it('puts the project official store first, then every linked store (Refactor 4.12)', async () => {
      mockFindProjectByIdRaw.mockResolvedValue({ id: 'proj1', officialMountPointId: 'official' })
      mockFindProjectMountLinks.mockResolvedValue([{ mountPointId: 'linked-a' }, { mountPointId: 'official' }, { mountPointId: 'linked-b' }])
      const pool = await resolveTieredMountPool({ projectId: 'proj1' })
      expect(pool.projectMountPointIds).toEqual(['official', 'linked-a', 'linked-b'])
    })

    it("roster: 'gated' withholds the project tier from a character off the roster", async () => {
      mockFindProjectMountLinks.mockResolvedValue([{ mountPointId: 'p1' }])
      mockRosterGatedProjectId.mockResolvedValue(undefined)
      const gated = await resolveTieredMountPool({ characterId: 'c1', projectId: 'proj1' }, { roster: 'gated' })
      expect(gated.projectMountPointIds).toEqual([])
      expect(mockRosterGatedProjectId).toHaveBeenCalledWith('proj1', 'c1')

      const open = await resolveTieredMountPool({ characterId: 'c1', projectId: 'proj1' }, { roster: 'open' })
      expect(open.projectMountPointIds).toEqual(['p1'])
    })

    it("enabled: 'require' drops disabled stores, General included; 'ignore' keeps them", async () => {
      mockFindProjectMountLinks.mockResolvedValue([{ mountPointId: 'p-on' }, { mountPointId: 'p-off' }])
      mockGetGeneralMountPointId.mockResolvedValue('global')
      mockFindMountById.mockImplementation(async (id: unknown) => ({ id, enabled: id !== 'p-off' && id !== 'global' }))

      const required = await resolveTieredMountPool({ characterMountPointId: 'char', projectId: 'proj1' }, { enabled: 'require' })
      expect(required.projectMountPointIds).toEqual(['p-on'])
      expect(required.globalMountPointId).toBeNull()
      expect(required.characterMountPointId).toBe('char')

      const ignored = await resolveTieredMountPool({ characterMountPointId: 'char', projectId: 'proj1' }, { enabled: 'ignore' })
      expect(ignored.projectMountPointIds).toEqual(['p-on', 'p-off'])
      expect(ignored.globalMountPointId).toBe('global')
    })

    it('uses the pre-resolved characterMountPointId fast path (no lookup)', async () => {
      const pool = await resolveTieredMountPool({ characterMountPointId: 'char' })
      expect(pool.characterMountPointId).toBe('char')
      expect(pool.groupMountPointIds).toEqual([])
      expect(mockFindCharacterById).not.toHaveBeenCalled()
    })

    it('ownership gate admits the vault when the user owns the character', async () => {
      mockFindCharacterById.mockResolvedValue({
        id: 'c1', userId: 'u1', characterDocumentMountPointId: 'vault1',
      })
      const pool = await resolveTieredMountPool(
        { userId: 'u1', characterId: 'c1' },
        { requireOwnership: true },
      )
      expect(pool.characterMountPointId).toBe('vault1')
    })

    it('ownership gate excludes the vault when the user does not own the character', async () => {
      mockFindCharacterById.mockResolvedValue({
        id: 'c1', userId: 'someone-else', characterDocumentMountPointId: 'vault1',
      })
      const pool = await resolveTieredMountPool(
        { userId: 'u1', characterId: 'c1' },
        { requireOwnership: true },
      )
      expect(pool.characterMountPointId).toBeNull()
    })

    it('resolves and dedups the project tier against character + global', async () => {
      mockFindProjectMountLinks.mockResolvedValue([
        { mountPointId: 'char' },
        { mountPointId: 'p1' },
        { mountPointId: 'global' },
      ])
      mockGetGeneralMountPointId.mockResolvedValue('global')
      const pool = await resolveTieredMountPool({
        characterMountPointId: 'char',
        projectId: 'proj1',
      })
      expect(pool.projectMountPointIds).toEqual(['p1'])
      expect(pool.globalMountPointId).toBe('global')
    })

    it('tolerates an unprovisioned general mount (null)', async () => {
      mockGetGeneralMountPointId.mockResolvedValue(null)
      const pool = await resolveTieredMountPool({ characterMountPointId: 'char' })
      expect(pool.globalMountPointId).toBeNull()
    })

    it('includes participant vaults, excluding any already in another tier', async () => {
      mockFindProjectMountLinks.mockResolvedValue([{ mountPointId: 'p1' }])
      mockGetGeneralMountPointId.mockResolvedValue('global')
      mockFindCharacterById.mockImplementation(async (id: string) => {
        const map: Record<string, string> = {
          partA: 'vaultA',
          partB: 'p1', // already a project mount → must be excluded from participants
        }
        return { id, userId: 'u1', characterDocumentMountPointId: map[id] ?? null }
      })
      const pool = await resolveTieredMountPool(
        { characterMountPointId: 'char', projectId: 'proj1', characterIds: ['partA', 'partB'] },
        { includeParticipants: true },
      )
      expect(pool.participantMountPointIds).toEqual(['vaultA'])
    })

    // ----- Group tier -----

    describe('a character whose vault cannot be read', () => {
      // Hydrating such a character throws, and a thrown lookup drops the
      // tier: the character would lose reach to the very vault that holds
      // the file to repair. The pool reads the row alone.
      beforeEach(() => {
        mockFindCharacterById.mockImplementation(async (id: string) => ({
          id,
          userId: 'user-1',
          characterDocumentMountPointId: `${id}-vault`,
        }))
      })

      it('still reaches that vault', async () => {
        const pool = await resolveTieredMountPool({ characterId: 'broken' })
        expect(pool.characterMountPointId).toBe('broken-vault')
        expect(mockHydrateCharacter).not.toHaveBeenCalled()
      })

      it('still reaches it through the ownership gate', async () => {
        const pool = await resolveTieredMountPool(
          { userId: 'user-1', characterId: 'broken' },
          { requireOwnership: true },
        )
        expect(pool.characterMountPointId).toBe('broken-vault')
        expect(mockHydrateCharacter).not.toHaveBeenCalled()
      })

      it('is still admitted as a participant', async () => {
        const pool = await resolveTieredMountPool(
          { characterId: 'speaker', characterIds: ['speaker', 'broken'] },
          { includeParticipants: true },
        )
        expect(pool.characterMountPointId).toBe('speaker-vault')
        expect(pool.participantMountPointIds).toEqual(['broken-vault'])
        expect(mockHydrateCharacter).not.toHaveBeenCalled()
      })
    })

    it('resolves the union of the responding character\'s groups (official + linked stores)', async () => {
      // Character c1 belongs to G1 and G2.
      mockFindMembersByCharacterId.mockResolvedValue([{ groupId: 'G1' }, { groupId: 'G2' }])
      mockFindGroupByIdRaw.mockImplementation(async (id: string) => ({
        id,
        officialMountPointId: id === 'G1' ? 'g1-official' : 'g2-official',
      }))
      mockFindGroupLinks.mockImplementation(async (id: string) =>
        id === 'G1' ? [{ mountPointId: 'g1-linked' }] : [],
      )
      const pool = await resolveTieredMountPool({ characterId: 'c1', characterMountPointId: 'char' })
      expect(pool.groupMountPointIds.sort()).toEqual(['g1-linked', 'g1-official', 'g2-official'].sort())
    })

    it('keys the group tier on the RESPONDING character — a non-member resolving in the same chat sees no group stores', async () => {
      mockFindMembersByCharacterId.mockImplementation(async (characterId: string) =>
        characterId === 'member' ? [{ groupId: 'G1' }] : [],
      )
      mockFindGroupByIdRaw.mockResolvedValue({ id: 'G1', officialMountPointId: 'g1-official' })
      mockFindGroupLinks.mockResolvedValue([])

      const memberPool = await resolveTieredMountPool({ characterId: 'member', characterMountPointId: 'm' })
      expect(memberPool.groupMountPointIds).toEqual(['g1-official'])

      const nonMemberPool = await resolveTieredMountPool({ characterId: 'other', characterMountPointId: 'o' })
      expect(nonMemberPool.groupMountPointIds).toEqual([])
    })

    it('dedups the group tier against the character vault and excludes group mounts from project/global', async () => {
      mockFindMembersByCharacterId.mockResolvedValue([{ groupId: 'G1' }])
      mockFindGroupByIdRaw.mockResolvedValue({ id: 'G1', officialMountPointId: 'shared' })
      mockFindGroupLinks.mockResolvedValue([{ mountPointId: 'char' }]) // collides with vault → dropped
      mockFindProjectMountLinks.mockResolvedValue([{ mountPointId: 'shared' }, { mountPointId: 'p1' }])
      mockGetGeneralMountPointId.mockResolvedValue('shared')

      const pool = await resolveTieredMountPool({
        characterId: 'c1',
        characterMountPointId: 'char',
        projectId: 'proj1',
      })
      expect(pool.groupMountPointIds).toEqual(['shared'])      // 'char' dropped (== vault)
      expect(pool.projectMountPointIds).toEqual(['p1'])         // 'shared' removed (in group)
      expect(pool.globalMountPointId).toBeNull()                // 'shared' removed (in group)
    })

    it('excludes group mounts from the participant tier', async () => {
      mockFindMembersByCharacterId.mockResolvedValue([{ groupId: 'G1' }])
      mockFindGroupByIdRaw.mockResolvedValue({ id: 'G1', officialMountPointId: 'g1-official' })
      mockFindGroupLinks.mockResolvedValue([])
      mockFindCharacterById.mockImplementation(async (id: string) => {
        const map: Record<string, string> = { partA: 'g1-official', partB: 'vaultB' }
        return { id, userId: 'u1', characterDocumentMountPointId: map[id] ?? null }
      })
      const pool = await resolveTieredMountPool(
        { characterId: 'c1', characterMountPointId: 'char', characterIds: ['partA', 'partB'] },
        { includeParticipants: true },
      )
      // partA's vault is a group mount → excluded from participants; partB stays.
      expect(pool.participantMountPointIds).toEqual(['vaultB'])
      expect(pool.groupMountPointIds).toEqual(['g1-official'])
    })

    it('fails soft when group membership lookup throws (drops the tier)', async () => {
      mockFindMembersByCharacterId.mockRejectedValue(new Error('mount index degraded'))
      const pool = await resolveTieredMountPool({ characterId: 'c1', characterMountPointId: 'char' })
      expect(pool.groupMountPointIds).toEqual([])
      expect(pool.characterMountPointId).toBe('char')
    })

    it('does not resolve groups without a characterId', async () => {
      const pool = await resolveTieredMountPool({ characterMountPointId: 'char' })
      expect(pool.groupMountPointIds).toEqual([])
      expect(mockFindMembersByCharacterId).not.toHaveBeenCalled()
    })
  })

  describe('doc-edit accessible write set (group writability)', () => {
    // The doc-edit write path computes its accessible-mount set via
    // resolveTieredMountPool({ characterId, characterIds }, { includeParticipants: true })
    // then flattenTierPool(pool, { includeParticipants: true }). Group mounts must be
    // treated like the character's own tier (writable), NOT like the read-only
    // participant (peer-vault) tier. These tests assert that property at the seam.
    beforeEach(() => {
      mockFindMembersByCharacterId.mockImplementation(async (characterId: string) =>
        characterId === 'member' ? [{ groupId: 'G1' }] : [],
      )
      mockFindGroupByIdRaw.mockResolvedValue({ id: 'G1', officialMountPointId: 'g1-official' })
      mockFindGroupLinks.mockResolvedValue([{ mountPointId: 'g1-linked' }])
      mockFindCharacterById.mockImplementation(async (id: string) => {
        const map: Record<string, string> = { peer: 'peer-vault' }
        return { id, userId: 'u1', characterDocumentMountPointId: map[id] ?? null }
      })
    })

    it('a member: the group official + linked stores enter the writable flatten and classify as `group` (not participant)', async () => {
      const pool = await resolveTieredMountPool(
        { characterId: 'member', characterMountPointId: 'm-vault', characterIds: ['peer'] },
        { includeParticipants: true },
      )
      const accessible = flattenTierPool(pool, { includeParticipants: true })
      expect(accessible).toEqual(expect.arrayContaining(['g1-official', 'g1-linked']))
      // Group mounts are the `group` tier — the writable seam treats this like the
      // character's own tier, unlike the read-only `participant` (peer) tier.
      expect(pool.groupMountPointIds).toEqual(expect.arrayContaining(['g1-official', 'g1-linked']))
      expect(pool.participantMountPointIds).toContain('peer-vault')
      expect(pool.participantMountPointIds).not.toContain('g1-official')
    })

    it('a non-member co-participant: the same group stores never enter their accessible set', async () => {
      const pool = await resolveTieredMountPool(
        { characterId: 'other', characterMountPointId: 'o-vault', characterIds: ['member'] },
        { includeParticipants: true },
      )
      const accessible = flattenTierPool(pool, { includeParticipants: true })
      expect(accessible).not.toContain('g1-official')
      expect(accessible).not.toContain('g1-linked')
      expect(pool.groupMountPointIds).toEqual([])
    })
  })

  describe('resolveProjectMountPointIds', () => {
    it('returns [] for a missing project id', async () => {
      expect(await resolveProjectMountPointIds(null)).toEqual([])
      expect(mockFindProjectMountLinks).not.toHaveBeenCalled()
    })

    it('maps project links to mount ids', async () => {
      mockFindProjectMountLinks.mockResolvedValue([{ mountPointId: 'p1' }, { mountPointId: 'p2' }])
      expect(await resolveProjectMountPointIds('proj1')).toEqual(['p1', 'p2'])
    })
  })

  describe('resolveProjectMountPointIdsForChat', () => {
    it('loads the chat then resolves its project tier', async () => {
      mockFindChatById.mockResolvedValue({ id: 'chat1', projectId: 'proj1' })
      mockFindProjectMountLinks.mockResolvedValue([{ mountPointId: 'p1' }])
      expect(await resolveProjectMountPointIdsForChat('chat1')).toEqual(['p1'])
    })

    it('returns [] for a project-less chat', async () => {
      mockFindChatById.mockResolvedValue({ id: 'chat1', projectId: null })
      expect(await resolveProjectMountPointIdsForChat('chat1')).toEqual([])
    })
  })

  describe('resolveGroupMountPointIdsForCharacter', () => {
    it('returns [] for a missing character id', async () => {
      expect(await resolveGroupMountPointIdsForCharacter(null)).toEqual([])
      expect(mockFindMembersByCharacterId).not.toHaveBeenCalled()
    })

    it('returns [] when the character belongs to no groups', async () => {
      mockFindMembersByCharacterId.mockResolvedValue([])
      expect(await resolveGroupMountPointIdsForCharacter('c1')).toEqual([])
    })

    it('unions official + linked stores across memberships and dedups', async () => {
      mockFindMembersByCharacterId.mockResolvedValue([{ groupId: 'G1' }, { groupId: 'G2' }])
      mockFindGroupByIdRaw.mockImplementation(async (id: string) => ({
        id,
        officialMountPointId: id === 'G1' ? 'shared-official' : 'shared-official', // same store in both
      }))
      mockFindGroupLinks.mockImplementation(async (id: string) =>
        id === 'G1' ? [{ mountPointId: 'g1-linked' }] : [{ mountPointId: 'g2-linked' }],
      )
      const ids = await resolveGroupMountPointIdsForCharacter('c1')
      expect(ids.sort()).toEqual(['g1-linked', 'g2-linked', 'shared-official'].sort())
    })

    it('fails soft to [] when the membership lookup throws', async () => {
      mockFindMembersByCharacterId.mockRejectedValue(new Error('degraded'))
      expect(await resolveGroupMountPointIdsForCharacter('c1')).toEqual([])
    })
  })

  describe('resolveGroupMountsForCharacter', () => {
    beforeEach(() => {
      mockFindMembersByCharacterId.mockResolvedValue([{ groupId: 'G1' }, { groupId: 'G2' }])
      mockFindGroupByIdRaw.mockImplementation(async (id: string) => ({
        id,
        name: id === 'G1' ? 'The Sisters' : 'The Regiment',
        officialMountPointId: `${id}-official`,
      }))
      mockFindGroupLinks.mockImplementation(async (id: string) =>
        id === 'G1'
          ? [{ mountPointId: 'shared-linked' }]
          : [{ mountPointId: 'shared-linked' }, { mountPointId: 'g2-linked' }],
      )
    })

    it('keeps each group with its name, official store first, linked after', async () => {
      expect(await resolveGroupMountsForCharacter('c1')).toEqual([
        { group: { id: 'G1', name: 'The Sisters' }, mountPointIds: ['G1-official', 'shared-linked'] },
        // A store linked to both groups is credited to the first only.
        { group: { id: 'G2', name: 'The Regiment' }, mountPointIds: ['G2-official', 'g2-linked'] },
      ])
    })

    it('flattens to exactly the flat resolver, in the same order', async () => {
      const grouped = await resolveGroupMountsForCharacter('c1')
      expect(await resolveGroupMountPointIdsForCharacter('c1')).toEqual(
        grouped.flatMap((g) => g.mountPointIds),
      )
    })

    it('drops a group whose lookup fails and keeps the rest', async () => {
      mockFindGroupLinks.mockImplementation(async (id: string) => {
        if (id === 'G1') throw new Error('store offline')
        return [{ mountPointId: 'g2-linked' }]
      })
      expect(await resolveGroupMountsForCharacter('c1')).toEqual([
        { group: { id: 'G2', name: 'The Regiment' }, mountPointIds: ['G2-official', 'g2-linked'] },
      ])
    })
  })
})
