/**
 * What the walk over the tiers answers when one of its reads fails (refactor
 * 5.1, S1.P17): the stores it has, and the tier it could not list whole. Each
 * read fails as the real repository's does.
 */

jest.mock('@/lib/instance-settings', () => ({ getGeneralMountPointId: jest.fn(async () => 'general') }));

import { getGeneralMountPointId } from '@/lib/instance-settings';
import { castGroupMounts, resolveCastPool } from '@/lib/mount-index/reach';
import {
  projectTierOf,
  resolveGroupMountsForCharacter,
  resolveMountPointIdsForGroup,
  resolveProjectMountPointIds,
  resolveProjectMountPointIdsForChat,
  resolveTieredMountPool,
} from '@/lib/mount-index/tiered-mount-pool';
import { ReachUnreadableError, requireWholeReach } from '@/lib/mount-index/unread-tier';
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories';
import { readError } from '../../../helpers/sqlite-fault';

let repos: FakeRepositories;

beforeEach(() => {
  repos = useFakeRepositories({
    characters: { findByIdRaw: (async (id: string) => ({ id, characterDocumentMountPointId: `vault-${id}` })) as never },
    projects: {
      findByIdRaw: (async (id: string) => ({ id, officialMountPointId: 'project-official' })) as never,
      canCharacterParticipate: async () => true,
    },
    projectDocMountLinks: { findByProjectId: (async () => [{ mountPointId: 'project-linked' }]) as never },
    groupCharacterMembers: { findByCharacterId: (async () => [{ groupId: 'g1' }, { groupId: 'g2' }]) as never },
    groups: { findByIdRaw: (async (id: string) => ({ id, name: id, officialMountPointId: `${id}-official` })) as never },
    groupDocMountLinks: { findByGroupId: (async (id: string) => [{ mountPointId: `${id}-linked` }]) as never },
    docMountPoints: { findById: (async (id: string) => ({ id, enabled: true })) as never },
    chats: { findById: (async (id: string) => ({ id, projectId: 'manor' })) as never },
  });
});

const unread = (tier: string, ownerId: string | null) => ({ tier, ownerId, error: expect.any(String) });
const walk = (over: { roster?: 'gated' | 'open'; outOfSight?: 'drop' | 'keep'; peers?: string[] } = {}) =>
  resolveTieredMountPool(
    { characterId: 'ada', characterIds: over.peers, projectId: 'manor' },
    { roster: over.roster ?? 'gated', outOfSight: over.outOfSight ?? 'keep', includeParticipants: !!over.peers },
  );

it('nothing is unread when every read is made', async () => {
  expect(await walk({ peers: ['bo'], outOfSight: 'drop' })).toEqual({
    characterMountPointId: 'vault-ada',
    participantMountPointIds: ['vault-bo'],
    groupMountPointIds: ['g1-official', 'g1-linked', 'g2-official', 'g2-linked'],
    projectMountPointIds: ['project-official', 'project-linked'],
    globalMountPointId: 'general',
    unread: [],
  });
});

describe('the project tier', () => {
  it('keeps what the pointer or the links gave when the other cannot be read', async () => {
    repos.failReads('projects', 'findByIdRaw');
    expect(await resolveProjectMountPointIds('manor')).toEqual({ mountPointIds: ['project-linked'], unread: [unread('project', 'manor')] });
    repos.mocks.projects.findByIdRaw.mockResolvedValue({ id: 'manor', officialMountPointId: 'project-official' } as never);
    repos.failReads('projectDocMountLinks', 'findByProjectId');
    expect(await resolveProjectMountPointIds('manor')).toEqual({ mountPointIds: ['project-official'], unread: [unread('project', 'manor')] });
  });

  it('is unread for a chat that cannot be read, because it may have a project', async () => {
    repos.failReads('chats', 'findById');
    expect(await resolveProjectMountPointIdsForChat('chat-1')).toEqual({ mountPointIds: [], unread: [unread('project', null)] });
  });

  it('stays closed when the roster cannot be read, and is unread', async () => {
    repos.failReads('projects', 'canCharacterParticipate');
    const pool = await walk();
    expect(pool.projectMountPointIds).toEqual([]);
    expect(pool.unread).toEqual([unread('project', 'manor')]);
    expect(projectTierOf(pool)).toEqual({ mountPointIds: [], unread: [unread('project', 'manor')] });
  });
});

describe('the group tier', () => {
  it('is unread for the character whose memberships cannot be read', async () => {
    repos.failReads('groupCharacterMembers', 'findByCharacterId');
    expect(await resolveGroupMountsForCharacter('ada')).toEqual({ groups: [], unread: [unread('group', 'ada')] });
    expect(await walk()).toMatchObject({ groupMountPointIds: [], characterMountPointId: 'vault-ada', unread: [unread('group', 'ada')] });
  });

  it('keeps the groups it could list, and names each it could not', async () => {
    repos.failReads('groupDocMountLinks', 'findByGroupId');
    expect(await resolveGroupMountsForCharacter('ada')).toEqual({
      groups: [
        { group: { id: 'g1', name: 'g1' }, mountPointIds: ['g1-official'] },
        { group: { id: 'g2', name: 'g2' }, mountPointIds: ['g2-official'] },
      ],
      unread: [unread('group', 'g1'), unread('group', 'g2')],
    });
    expect(await resolveMountPointIdsForGroup('g1')).toEqual({ mountPointIds: ['g1-official'], unread: [unread('group', 'g1')] });
    expect((await castGroupMounts(['ada'], ['g1'])).unread).toHaveLength(3);
  });
});

it('a store that cannot be looked up is left out as unread, and one that may not be read is only left out', async () => {
  repos.mocks.docMountPoints.findById.mockImplementation((async (id: string) => ({ id, enabled: id !== 'g1-linked', conversionStatus: 'idle', mountType: 'filesystem', lastScannedAt: null })) as never);
  expect(await walk({ outOfSight: 'drop' })).toMatchObject({ groupMountPointIds: ['g1-official', 'g2-official', 'g2-linked'], unread: [] });
  repos.failReads('docMountPoints', 'findById');
  const pool = await walk({ outOfSight: 'drop' });
  expect(pool).toMatchObject({ characterMountPointId: null, groupMountPointIds: [], projectMountPointIds: [], globalMountPointId: null });
  expect([...new Set(pool.unread.map(({ tier }) => tier))]).toEqual(['character', 'group', 'project', 'general']);
});

it('a character, a peer, a cast member and General that cannot be read are each unread', async () => {
  repos.failReads('characters', 'findByIdRaw');
  jest.mocked(getGeneralMountPointId).mockRejectedValueOnce(readError('instance_settings')).mockRejectedValueOnce(readError('instance_settings'));
  expect((await walk({ peers: ['bo'] })).unread).toEqual([unread('character', 'ada'), unread('general', null), unread('participant', 'bo')]);
  const cast = await resolveCastPool({ userId: 'user-1', characterIds: ['bo'], projectId: 'manor' });
  expect(cast.liveCharacterIds).toEqual([]);
  expect(cast.unread).toEqual([unread('participant', 'bo'), unread('general', null)]);
});

describe('requireWholeReach', () => {
  it('hands back a reach that was read whole, and refuses one that was not in a sentence without the driver\'s words', async () => {
    const whole = await resolveProjectMountPointIds('manor');
    expect(requireWholeReach(whole, 'move the item')).toBe(whole);

    repos.failReads('projectDocMountLinks', 'findByProjectId');
    const partial = await resolveProjectMountPointIds('manor');
    const refuse = () => requireWholeReach(partial, 'move the item');
    expect(refuse).toThrow(ReachUnreadableError);
    expect(refuse).toThrow("Could not move the item: the project's stores could not be read just now. Nothing was changed; try again in a moment.");
    expect(refuse).toThrow(expect.objectContaining({ code: 'READ_FAILED', unreadable: true }));
  });
});
