/**
 * Unit tests for the shared four-tier state cascade resolver.
 *
 * Strategy: mock getRepositories, readGeneralStateTier and the two stores'
 * "is state.json usable" checks. No real database.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('@/lib/repositories/factory');

jest.mock('@/lib/mount-index/general-state', () => ({
  readGeneralStateTier: jest.fn(),
}));
jest.mock('@/lib/projects/project-store/overlay', () => ({ readProjectStoreUnreadableState: jest.fn() }));
jest.mock('@/lib/groups/group-store/overlay', () => ({ readGroupStoreUnreadableState: jest.fn() }));

import {
  resolveStateCascade,
  resolveGroupForContext,
  loadGroupCandidates,
  StateGroupResolutionError,
  type GroupScope,
} from '@/lib/state/state-cascade';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';
import { readGroupStoreUnreadableState } from '@/lib/groups/group-store/overlay';
import { readGeneralStateTier } from '@/lib/mount-index/general-state';
import { readProjectStoreUnreadableState } from '@/lib/projects/project-store/overlay';

const getRepositoriesMock = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;
const generalTierMock = jest.mocked(readGeneralStateTier);
const projectUnreadableMock = jest.mocked(readProjectStoreUnreadableState);
const groupUnreadableMock = jest.mocked(readGroupStoreUnreadableState);

interface Membership { groupId: string; characterId: string; }
interface FakeGroup { id: string; name: string; state?: Record<string, unknown>; }

function setupRepos(opts: {
  project?: { id: string; state?: unknown } | null;
  projectThrows?: boolean;
  memberships?: Record<string, Membership[]>; // by characterId
  groups?: Record<string, FakeGroup>;         // by id
  groupThrowsFor?: string[];
} = {}) {
  const memberships = opts.memberships ?? {};
  const groups = opts.groups ?? {};
  const groupThrowsFor = new Set(opts.groupThrowsFor ?? []);

  getRepositoriesMock.mockReturnValue({
    projects: {
      findById: jest.fn(async (id: string) => {
        if (opts.projectThrows) throw new Error('store unavailable');
        return opts.project && opts.project.id === id ? opts.project : null;
      }),
    },
    groupCharacterMembers: {
      findByCharacterId: jest.fn(async (characterId: string) => memberships[characterId] ?? []),
    },
    groups: {
      findById: jest.fn(async (id: string) => {
        if (groupThrowsFor.has(id)) throw new Error('group store unavailable');
        return groups[id] ?? null;
      }),
    },
  });
}

function chat(overrides: Partial<{ id: string; state: Record<string, unknown>; projectId: string; participants: unknown[] }> = {}) {
  return {
    id: 'chat-1',
    state: {},
    participants: [],
    ...overrides,
  } as never;
}

beforeEach(() => {
  jest.clearAllMocks();
  generalTierMock.mockResolvedValue({ state: {}, readable: true });
  projectUnreadableMock.mockResolvedValue(null);
  groupUnreadableMock.mockResolvedValue(null);
});

describe('resolveStateCascade — precedence', () => {
  it('merges general < group < project < chat on colliding keys', async () => {
    generalTierMock.mockResolvedValue({ state: { k: 'general', g: 1 }, readable: true });
    setupRepos({
      project: { id: 'p1', state: { k: 'project', p: 1 } },
      memberships: { 'char-1': [{ groupId: 'grp-1', characterId: 'char-1' }] },
      groups: { 'grp-1': { id: 'grp-1', name: 'Alpha', state: { k: 'group', gr: 1 } } },
    });

    const result = await resolveStateCascade({
      chat: chat({ projectId: 'p1', state: { k: 'chat', c: 1 } }),
      groupScope: { kind: 'character', characterId: 'char-1' },
    });

    expect(result.merged.k).toBe('chat');
    expect(result.merged).toEqual({ k: 'chat', g: 1, gr: 1, p: 1, c: 1 });
    expect(result.groupTier.status).toBe('single');
    expect(result.groupTier.appliedGroupId).toBe('grp-1');
  });
});

describe('resolveStateCascade — group tier exactly-one rule', () => {
  it('status none with zero groups', async () => {
    setupRepos({ memberships: { 'char-1': [] } });
    const result = await resolveStateCascade({
      chat: chat(),
      groupScope: { kind: 'character', characterId: 'char-1' },
    });
    expect(result.groupTier.status).toBe('none');
    expect(result.groupState).toEqual({});
  });

  it('skips the tier and reports ambiguous with two groups', async () => {
    setupRepos({
      memberships: { 'char-1': [
        { groupId: 'grp-1', characterId: 'char-1' },
        { groupId: 'grp-2', characterId: 'char-1' },
      ] },
      groups: {
        'grp-1': { id: 'grp-1', name: 'Alpha', state: { a: 1 } },
        'grp-2': { id: 'grp-2', name: 'Beta', state: { b: 2 } },
      },
    });
    const result = await resolveStateCascade({
      chat: chat(),
      groupScope: { kind: 'character', characterId: 'char-1' },
    });
    expect(result.groupTier.status).toBe('ambiguous');
    expect(result.groupTier.candidates).toHaveLength(2);
    expect(result.groupState).toEqual({});
    expect(result.merged).toEqual({});
  });
});

describe('resolveStateCascade — participants-union scope', () => {
  it('unions active character participants, skips removed / non-character, dedups', async () => {
    setupRepos({
      memberships: {
        'char-1': [{ groupId: 'grp-1', characterId: 'char-1' }],
        'char-2': [{ groupId: 'grp-1', characterId: 'char-2' }], // same group → dedup
      },
      groups: { 'grp-1': { id: 'grp-1', name: 'Alpha', state: { a: 1 } } },
    });
    const participants = [
      { type: 'CHARACTER', characterId: 'char-1', status: 'active' },
      { type: 'CHARACTER', characterId: 'char-2', status: 'active' },
      { type: 'CHARACTER', characterId: 'char-3', status: 'removed' },
      { type: 'USER', characterId: 'user-1', status: 'active' },
    ];
    const result = await resolveStateCascade({
      chat: chat({ participants }),
      groupScope: { kind: 'participants-union' },
    });
    expect(result.groupTier.status).toBe('single');
    expect(result.groupState).toEqual({ a: 1 });
  });
});

describe('resolveStateCascade — degradation', () => {
  it('degrades project tier to {} when the project read throws', async () => {
    setupRepos({ projectThrows: true });
    const result = await resolveStateCascade({
      chat: chat({ projectId: 'p1', state: { c: 1 } }),
      groupScope: { kind: 'none' },
    });
    expect(result.projectState).toEqual({});
    expect(result.merged).toEqual({ c: 1 });
  });

  it('drops a group whose store is unavailable', async () => {
    setupRepos({
      memberships: { 'char-1': [
        { groupId: 'grp-1', characterId: 'char-1' },
        { groupId: 'grp-2', characterId: 'char-1' },
      ] },
      groups: { 'grp-2': { id: 'grp-2', name: 'Beta', state: { b: 2 } } },
      groupThrowsFor: ['grp-1'],
    });
    const result = await resolveStateCascade({
      chat: chat(),
      groupScope: { kind: 'character', characterId: 'char-1' },
    });
    // grp-1 dropped → only grp-2 survives → single
    expect(result.groupTier.status).toBe('single');
    expect(result.groupState).toEqual({ b: 2 });
  });
});

describe('resolveStateCascade — unreadable tiers (#1046)', () => {
  const BROKEN = { raw: '{ lanternOil: 12 }', error: 'not JSON' };
  const character: GroupScope = { kind: 'character', characterId: 'char-1' };
  const memberOf = (...ids: string[]) => ({
    'char-1': ids.map((groupId) => ({ groupId, characterId: 'char-1' })),
  });
  const alpha = { id: 'grp-1', name: 'Alpha', state: {} };
  const resolve = (groupScope: GroupScope = character) =>
    resolveStateCascade({ chat: chat({ projectId: 'p1' }), groupScope });

  it('names none when every tier answers, empty or absent ones included', async () => {
    setupRepos({ project: { id: 'p1', state: {} }, memberships: memberOf('grp-1', 'grp-gone'), groups: { 'grp-1': alpha } });
    expect((await resolve()).unreadableTiers).toEqual([]);
    setupRepos({ project: null });
    expect((await resolve()).unreadableTiers).toEqual([]);
  });

  it('does not check the file again when state came through', async () => {
    setupRepos({
      project: { id: 'p1', state: { a: 1 } },
      memberships: memberOf('grp-1'), groups: { 'grp-1': { ...alpha, state: { b: 1 } } },
    });
    await resolve();
    expect(projectUnreadableMock).not.toHaveBeenCalled();
    expect(groupUnreadableMock).not.toHaveBeenCalled();
  });

  it('names the project when its read fails, its state.json is unusable, or that cannot be told', async () => {
    setupRepos({ projectThrows: true });
    expect((await resolve()).unreadableTiers).toEqual(['project']);

    setupRepos({ project: { id: 'p1', state: {} } });
    projectUnreadableMock.mockResolvedValueOnce(BROKEN);
    expect((await resolve()).unreadableTiers).toEqual(['project']);
    projectUnreadableMock.mockRejectedValueOnce(new Error('index locked'));
    expect((await resolve()).unreadableTiers).toEqual(['project']);

    setupRepos({ project: { id: 'p1', state: [1, 2] } });
    projectUnreadableMock.mockResolvedValueOnce(BROKEN);
    const result = await resolve();
    expect(result.unreadableTiers).toEqual(['project']);
    expect(result.projectState).toEqual({});
  });

  it('names the group when the applied one\'s state.json is unusable or that cannot be told', async () => {
    setupRepos({ memberships: memberOf('grp-1'), groups: { 'grp-1': alpha } });
    groupUnreadableMock.mockResolvedValueOnce(BROKEN);
    expect((await resolve()).unreadableTiers).toEqual(['group']);
    groupUnreadableMock.mockRejectedValueOnce(new Error('index locked'));
    expect((await resolve()).unreadableTiers).toEqual(['group']);
  });

  it('names the group when one of two fails to load, and when the only one does', async () => {
    const groups = { 'grp-2': { id: 'grp-2', name: 'Beta', state: { b: 2 } } };
    setupRepos({ memberships: memberOf('grp-1', 'grp-2'), groups, groupThrowsFor: ['grp-1'] });
    const one = await resolve();
    expect(one.groupTier.status).toBe('single');
    expect(one.unreadableTiers).toEqual(['group']);

    setupRepos({ memberships: memberOf('grp-1'), groupThrowsFor: ['grp-1'] });
    expect((await resolve()).unreadableTiers).toEqual(['group']);
  });

  it('does not name the group when two others already rule the tier out', async () => {
    const groups = { 'grp-2': { ...alpha, id: 'grp-2' }, 'grp-3': { ...alpha, id: 'grp-3' } };
    setupRepos({ memberships: memberOf('grp-1', 'grp-2', 'grp-3'), groups, groupThrowsFor: ['grp-1'] });
    const result = await resolve();
    expect(result.groupTier.status).toBe('ambiguous');
    expect(result.unreadableTiers).toEqual([]);
  });

  it('names general when its file could not be used', async () => {
    setupRepos({});
    generalTierMock.mockResolvedValue({ state: {}, readable: false });
    expect((await resolve()).unreadableTiers).toEqual(['general']);
  });

  it('reads the stores so that a failed query is not taken for "no row"', async () => {
    // What a repository does with a failed read: its fallback, or a throw when asked to be strict.
    const failedRead = <T>(fallback: T) => async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return fallback;
    };
    getRepositoriesMock.mockReturnValue({
      projects: { findById: failedRead(null) },
      groupCharacterMembers: { findByCharacterId: failedRead([]) },
      groups: { findById: failedRead(null) },
    });
    const result = await resolve();
    expect(result.unreadableTiers).toEqual(['project', 'group']);
    expect(result.merged).toEqual({});
  });
});

describe('resolveGroupForContext', () => {
  const groups = [
    { id: 'grp-1', name: 'Alpha', state: { a: 1 } },
    { id: 'grp-2', name: 'Beta', state: { b: 2 } },
  ] as never[];

  it('NO_GROUPS when there are no candidates', () => {
    try {
      resolveGroupForContext({ candidates: [] });
      fail('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(StateGroupResolutionError);
      expect((e as StateGroupResolutionError).code).toBe('NO_GROUPS');
    }
  });

  it('returns the sole candidate when ref omitted', () => {
    const g = resolveGroupForContext({ candidates: [groups[0]] });
    expect((g as { id: string }).id).toBe('grp-1');
  });

  it('GROUP_REF_REQUIRED when omitted with 2+ candidates', () => {
    expect(() => resolveGroupForContext({ candidates: groups }))
      .toThrow(StateGroupResolutionError);
    try {
      resolveGroupForContext({ candidates: groups });
    } catch (e) {
      expect((e as StateGroupResolutionError).code).toBe('GROUP_REF_REQUIRED');
    }
  });

  it('matches by id', () => {
    const g = resolveGroupForContext({ groupRef: 'grp-2', candidates: groups });
    expect((g as { id: string }).id).toBe('grp-2');
  });

  it('matches by case-insensitive name', () => {
    const g = resolveGroupForContext({ groupRef: 'alpha', candidates: groups });
    expect((g as { id: string }).id).toBe('grp-1');
  });

  it('GROUP_NOT_FOUND when nothing matches', () => {
    try {
      resolveGroupForContext({ groupRef: 'Zed', candidates: groups });
    } catch (e) {
      expect((e as StateGroupResolutionError).code).toBe('GROUP_NOT_FOUND');
    }
  });

  it('GROUP_AMBIGUOUS when a name matches multiple candidates', () => {
    const dup = [
      { id: 'grp-1', name: 'Alpha', state: {} },
      { id: 'grp-3', name: 'alpha', state: {} },
    ] as never[];
    try {
      resolveGroupForContext({ groupRef: 'Alpha', candidates: dup });
    } catch (e) {
      expect((e as StateGroupResolutionError).code).toBe('GROUP_AMBIGUOUS');
    }
  });
});

describe('loadGroupCandidates', () => {
  it('finds no group for scope none, and misses none', async () => {
    setupRepos({});
    const scope: GroupScope = { kind: 'none' };
    expect(await loadGroupCandidates(chat(), scope)).toEqual({ groups: [], incomplete: false });
  });
});
