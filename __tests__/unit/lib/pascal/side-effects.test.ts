/**
 * Custom tools — the side-effect applier: tier resolution ("write where it
 * lives", chat default, ambiguous-group shadowing), one batched write per
 * touched store, the apply-time underscore guard, metadata read-modify-write,
 * the no-character and no-cascade skips, and per-store fail-soft.
 */

import { applyCustomToolEffects } from '@/lib/pascal/side-effects'
import type { ResolvedEffect } from '@/lib/pascal/custom-tools'
import type { StateCascadeResult } from '@/lib/state/state-cascade'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/mount-index/general-state', () => ({
  writeGeneralState: jest.fn(),
}))

jest.mock('@/lib/pascal/wardrobe-effects', () => ({
  applyWardrobeEffects: jest.fn(),
}))

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { writeGeneralState } from '@/lib/mount-index/general-state'
import { applyWardrobeEffects } from '@/lib/pascal/wardrobe-effects'

const mockGetRepositories = getRepositories as jest.Mock
const mockWriteGeneralState = writeGeneralState as jest.Mock
const mockApplyWardrobeEffects = applyWardrobeEffects as jest.Mock

function repos() {
  return {
    chats: { update: jest.fn() },
    projects: { update: jest.fn() },
    groups: { update: jest.fn() },
    // No vault: the applier's check of `metadata.json` finds no file, and the snapshot is the base.
    characters: { findByIdRaw: jest.fn(async (id: string) => ({ id })), update: jest.fn() },
  }
}

let db: ReturnType<typeof repos>

beforeEach(() => {
  jest.clearAllMocks()
  db = repos()
  mockGetRepositories.mockReturnValue(db)
  mockApplyWardrobeEffects.mockResolvedValue([])
})

function cascade(overrides: Partial<StateCascadeResult> = {}): StateCascadeResult {
  return {
    chatState: {},
    projectState: {},
    groupState: {},
    generalState: {},
    merged: {},
    groupTier: { status: 'none', candidates: [] },
    unreadableTiers: [],
    ...overrides,
  }
}

/** Shorthand for an applicable state-target resolution. */
function stateEffect(index: number, path: Array<string | number>, value: number | string | boolean): ResolvedEffect {
  return { index, target: { kind: 'state', path, raw: `state.${path.join('.')}` }, value }
}

function metadataEffect(index: number, key: string, value: number | string | boolean): ResolvedEffect {
  return { index, target: { kind: 'metadata', key, raw: `metadata.${key}` }, value }
}

function apply(
  effects: ResolvedEffect[],
  overrides: Partial<Parameters<typeof applyCustomToolEffects>[0]> = {},
) {
  return applyCustomToolEffects({
    userId: 'user-1',
    chatId: 'chat-1',
    toolName: 'unlock',
    effects,
    cascade: cascade(),
    characterId: 'char-1',
    metadataSnapshot: {},
    ...overrides,
  })
}

describe('tier resolution — write where it lives', () => {
  it('writes a key already at the chat tier back to the chat', async () => {
    const applied = await apply([stateEffect(0, ['encounter', 'count'], 3)], {
      cascade: cascade({ chatState: { encounter: { count: 1 } } }),
    })
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { encounter: { count: 3 } } })
    expect(applied).toEqual([{ target: 'state.encounter.count', previous: 1, next: 3, tier: 'chat' }])
  })

  it('writes a key living at the project tier to the project', async () => {
    await apply([stateEffect(0, ['campaign', 'act'], 2)], {
      cascade: cascade({ projectId: 'proj-1', projectState: { campaign: { act: 1 } } }),
    })
    expect(db.projects.update).toHaveBeenCalledWith('proj-1', { state: { campaign: { act: 2 } } })
    expect(db.chats.update).not.toHaveBeenCalled()
  })

  it('writes a key living at the group tier to the single applicable group', async () => {
    await apply([stateEffect(0, ['fleet'], 'scattered')], {
      cascade: cascade({
        groupState: { fleet: 'massed' },
        groupTier: { status: 'single', candidates: [{ id: 'grp-1', name: 'Armada' }], appliedGroupId: 'grp-1' },
      }),
    })
    expect(db.groups.update).toHaveBeenCalledWith('grp-1', { state: { fleet: 'scattered' } })
  })

  it('writes a key living at the general tier to general state', async () => {
    await apply([stateEffect(0, ['weather'], 'rain')], {
      cascade: cascade({ generalState: { weather: 'fog' } }),
    })
    expect(mockWriteGeneralState).toHaveBeenCalledWith({ weather: 'rain' })
    expect(db.chats.update).not.toHaveBeenCalled()
  })

  it('defaults a key found nowhere to the chat tier', async () => {
    const applied = await apply([stateEffect(0, ['fresh'], true)])
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { fresh: true } })
    expect(applied[0].tier).toBe('chat')
  })

  it('never searches the project tier without a projectId', async () => {
    await apply([stateEffect(0, ['campaign'], 2)], {
      cascade: cascade({ projectState: { campaign: 1 } }),
    })
    expect(db.projects.update).not.toHaveBeenCalled()
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { campaign: 2 } })
  })

  it('shadows a group-only key at the chat tier when groups are ambiguous', async () => {
    // The exactly-one rule: with 2+ applicable groups the cascade's group tier
    // contributed nothing, so the key is invisible here — consistent with the
    // read side, documented rather than "fixed".
    await apply([stateEffect(0, ['fleet'], 'scattered')], {
      cascade: cascade({
        groupTier: {
          status: 'ambiguous',
          candidates: [
            { id: 'grp-1', name: 'Armada' },
            { id: 'grp-2', name: 'Flotilla' },
          ],
        },
      }),
    })
    expect(db.groups.update).not.toHaveBeenCalled()
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { fleet: 'scattered' } })
  })

  it('prefers the chat tier when a key lives at several tiers', async () => {
    await apply([stateEffect(0, ['count'], 9)], {
      cascade: cascade({ chatState: { count: 1 }, projectId: 'proj-1', projectState: { count: 2 } }),
    })
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { count: 9 } })
    expect(db.projects.update).not.toHaveBeenCalled()
  })
})

describe('batching and in-run ordering', () => {
  it('issues ONE write per touched store, whatever the effect count', async () => {
    await apply(
      [
        stateEffect(0, ['a'], 1),
        stateEffect(1, ['b'], 2),
        stateEffect(2, ['campaign', 'act'], 3),
      ],
      { cascade: cascade({ projectId: 'proj-1', projectState: { campaign: {} } }) },
    )
    expect(db.chats.update).toHaveBeenCalledTimes(1)
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { a: 1, b: 2 } })
    expect(db.projects.update).toHaveBeenCalledTimes(1)
  })

  it('lets sequential effects see each other through the local copies', async () => {
    const applied = await apply([stateEffect(0, ['tally'], 5), stateEffect(1, ['tally'], 6)])
    // The second write found the first one's key at the chat tier and its value
    // as `previous` — deterministic in-run ordering, never a store re-read.
    expect(applied).toEqual([
      { target: 'state.tally', next: 5, tier: 'chat' },
      { target: 'state.tally', previous: 5, next: 6, tier: 'chat' },
    ])
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { tally: 6 } })
  })
})

describe('the underscore guard, re-checked at apply time', () => {
  it('refuses a user-only first segment and writes nothing for it', async () => {
    const applied = await apply([
      { index: 0, target: { kind: 'state', path: ['_secrets', 'combo'], raw: 'state._secrets.combo' }, value: 1 },
      stateEffect(1, ['open'], true),
    ])
    expect(applied).toEqual([{ target: 'state.open', next: true, tier: 'chat' }])
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { open: true } })
  })
})

describe('metadata effects', () => {
  it('read-modify-writes the snapshot as one whole-object update', async () => {
    const applied = await apply(
      [metadataEffect(0, 'lockpick', 'broken pick'), metadataEffect(1, 'attempts', 3)],
      { metadataSnapshot: { lockpick: 'good pick', unrelated: true } },
    )
    expect(db.characters.update).toHaveBeenCalledTimes(1)
    expect(db.characters.update).toHaveBeenCalledWith('char-1', {
      metadata: { lockpick: 'broken pick', unrelated: true, attempts: 3 },
    })
    expect(applied).toEqual([
      { target: 'metadata.lockpick', previous: 'good pick', next: 'broken pick' },
      { target: 'metadata.attempts', next: 3 },
    ])
  })

  it('skips metadata effects when no character rolled', async () => {
    const applied = await apply([metadataEffect(0, 'lockpick', 'broken'), stateEffect(1, ['x'], 1)], {
      characterId: null,
    })
    expect(db.characters.update).not.toHaveBeenCalled()
    expect(applied).toEqual([{ target: 'state.x', next: 1, tier: 'chat' }])
  })
})

describe('fail-soft behaviour', () => {
  it('skips state effects when the cascade could not be read, keeping metadata', async () => {
    const applied = await apply([stateEffect(0, ['x'], 1), metadataEffect(1, 'k', 'v')], { cascade: null })
    expect(db.chats.update).not.toHaveBeenCalled()
    expect(applied).toEqual([{ target: 'metadata.k', next: 'v' }])
  })

  it('drops one store\'s effects when its write fails, keeping the others', async () => {
    db.chats.update.mockRejectedValue(new Error('disk on fire'))
    const applied = await apply([stateEffect(0, ['x'], 1), metadataEffect(1, 'k', 'v')])
    expect(applied).toEqual([{ target: 'metadata.k', next: 'v' }])
  })

  it('drops the effects on a record that has gone, and keeps those the job child buffers', async () => {
    db.chats.update.mockResolvedValue(null)
    db.characters.update.mockResolvedValue(undefined)
    const applied = await apply([stateEffect(0, ['x'], 1), metadataEffect(1, 'k', 'v')])
    expect(applied).toEqual([{ target: 'metadata.k', next: 'v' }])
  })

  it('survives a vault that disappeared mid-run', async () => {
    db.characters.update.mockRejectedValue(new Error('CharacterVaultUnavailableError: gone'))
    const applied = await apply([metadataEffect(0, 'k', 'v'), stateEffect(1, ['x'], 1)])
    expect(applied).toEqual([{ target: 'state.x', next: 1, tier: 'chat' }])
  })

  it('ignores skipped resolutions and writes nothing when nothing applies', async () => {
    const applied = await apply([{ index: 0, skipped: 'condition did not hold' }])
    expect(applied).toEqual([])
    expect(db.chats.update).not.toHaveBeenCalled()
    expect(db.characters.update).not.toHaveBeenCalled()
    expect(mockWriteGeneralState).not.toHaveBeenCalled()
  })
})

describe('wardrobe gestures beside the writes', () => {
  const wear = (index: number, items: string[]): ResolvedEffect => ({ index, wardrobe: { action: 'wear', items } })

  it('hands the gestures to the wardrobe applier after the writes commit, with the turn set', async () => {
    const order: string[] = []
    db.chats.update.mockImplementation(async () => order.push('chat write'))
    mockApplyWardrobeEffects.mockImplementation(async () => {
      order.push('wardrobe')
      return []
    })
    const pending = new Set<string>()

    await apply([wear(0, ['Cloak']), stateEffect(1, ['count'], 1)], { pendingWardrobeAnnouncements: pending })

    expect(order).toEqual(['chat write', 'wardrobe'])
    expect(mockApplyWardrobeEffects).toHaveBeenCalledWith({
      userId: 'user-1',
      chatId: 'chat-1',
      toolName: 'unlock',
      characterId: 'char-1',
      gestures: [{ index: 0, wardrobe: { action: 'wear', items: ['Cloak'] } }],
      pendingWardrobeAnnouncements: pending,
    })
  })

  it('returns writes and wardrobe changes merged back into effect order', async () => {
    mockApplyWardrobeEffects.mockResolvedValue([
      { index: 0, applied: { target: 'wardrobe.wear', previous: {}, next: { item: { id: 'a', title: 'A' } } } },
      { index: 0, applied: { target: 'wardrobe.wear', previous: {}, next: { item: { id: 'b', title: 'B' } } } },
      { index: 2, applied: { target: 'wardrobe.clear_slot', previous: {}, next: { slot: 'hair' } } },
    ])

    const applied = await apply([wear(0, ['A', 'B']), stateEffect(1, ['count'], 1), wear(2, []), metadataEffect(3, 'k', 2)])

    expect(applied.map((a) => a.target)).toEqual([
      'wardrobe.wear',
      'wardrobe.wear',
      'state.count',
      'wardrobe.clear_slot',
      'metadata.k',
    ])
  })

  it('never calls the wardrobe applier for a run with no gestures', async () => {
    await apply([stateEffect(0, ['count'], 1)])
    expect(mockApplyWardrobeEffects).not.toHaveBeenCalled()
  })
})

describe('log effects', () => {
  beforeEach(() => {
    ;(db as unknown as { logEntries: { create: jest.Mock } }).logEntries = {
      create: jest.fn(async (data: Record<string, unknown>) => ({ id: 'entry-1', ...data })),
    }
  })

  const logs = () => (db as unknown as { logEntries: { create: jest.Mock } }).logEntries

  it('writes each line against the chat and rolling character, in effect order after the writes', async () => {
    const applied = await apply([
      { index: 0, log: 'Picked the lock' },
      stateEffect(1, ['opened'], true),
    ])

    expect(logs().create).toHaveBeenCalledWith({ message: 'Picked the lock', chatId: 'chat-1', characterId: 'char-1' })
    expect(applied).toEqual([
      { target: 'log', next: { id: 'entry-1', message: 'Picked the lock' } },
      { target: 'state.opened', next: true, tier: 'chat' },
    ])
  })

  it('writes a line for a run nobody made, with no author', async () => {
    await apply([{ index: 0, log: 'The hour struck' }], { characterId: null })
    expect(logs().create).toHaveBeenCalledWith(expect.objectContaining({ characterId: null }))
  })

  it('drops a failed line from the record without sinking the run', async () => {
    logs().create.mockRejectedValueOnce(new Error('degraded'))
    const applied = await apply([{ index: 0, log: 'Lost' }, stateEffect(1, ['kept'], 1)])
    expect(applied).toEqual([{ target: 'state.kept', next: 1, tier: 'chat' }])
  })
})

describe('a state tier that could not be read (#1046)', () => {
  const single = { status: 'single' as const, candidates: [{ id: 'grp-1', name: 'Armada' }], appliedGroupId: 'grp-1' }

  function expectNoStateWrite() {
    expect(db.chats.update).not.toHaveBeenCalled()
    expect(db.projects.update).not.toHaveBeenCalled()
    expect(db.groups.update).not.toHaveBeenCalled()
    expect(mockWriteGeneralState).not.toHaveBeenCalled()
  }

  it.each(['project', 'group', 'general'] as const)('skips a key found nowhere while the %s tier is unreadable', async (tier) => {
    const warn = jest.spyOn(logger, 'warn')
    const applied = await apply([stateEffect(0, ['lanternOil'], 3)], {
      cascade: cascade({ projectId: 'proj-1', unreadableTiers: [tier] }),
    })
    expect(applied).toEqual([])
    expectNoStateWrite()
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not be read'),
      expect.objectContaining({ target: 'state.lanternOil', unreadableTiers: [tier] }),
    )
  })

  it('still updates a key already in chat state, whatever else is unreadable', async () => {
    const applied = await apply([stateEffect(0, ['lanternOil'], 3)], {
      cascade: cascade({
        chatState: { lanternOil: 9 }, projectId: 'proj-1', unreadableTiers: ['project', 'group', 'general'],
      }),
    })
    expect(applied).toEqual([{ target: 'state.lanternOil', previous: 9, next: 3, tier: 'chat' }])
    expect(db.chats.update).toHaveBeenCalledWith('chat-1', { state: { lanternOil: 3 } })
  })

  it('still writes a readable project\'s key while a lower tier is unreadable', async () => {
    await apply([stateEffect(0, ['lanternOil'], 3)], {
      cascade: cascade({ projectId: 'proj-1', projectState: { lanternOil: 9 }, unreadableTiers: ['general'] }),
    })
    expect(db.projects.update).toHaveBeenCalledWith('proj-1', { state: { lanternOil: 3 } })
  })

  it('does not write below the unreadable tier, where the found value may be the hidden one', async () => {
    await apply([stateEffect(0, ['lanternOil'], 3)], {
      cascade: cascade({ projectId: 'proj-1', generalState: { lanternOil: 9 }, unreadableTiers: ['project'] }),
    })
    expectNoStateWrite()
  })

  it('does not write the one group that loaded when another did not', async () => {
    await apply([stateEffect(0, ['lanternOil'], 3)], {
      cascade: cascade({ groupState: { lanternOil: 9 }, groupTier: single, unreadableTiers: ['group'] }),
    })
    expectNoStateWrite()
  })

  it('keeps the run\'s other effects', async () => {
    const applied = await apply([stateEffect(0, ['lanternOil'], 3), metadataEffect(1, 'tired', true)], {
      cascade: cascade({ projectId: 'proj-1', unreadableTiers: ['project'] }),
    })
    expect(applied.map((entry) => entry.target)).toEqual(['metadata.tired'])
  })
})
