/**
 * The staleness review's writer: every move is re-checked against the rows as
 * they stand, a stale row goes cold under its superseder, links that pointed
 * at it are re-aimed, and the caches hear about it. Invented example: Mara's
 * "Tobias does not know about the job offer" beside the note that she told him.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('../../index-store', () => ({
  memoryIndex: { setTier: jest.fn() },
}))

jest.mock('../../recall/archive', () => ({
  invalidateFrozenArchive: jest.fn(),
}))

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}))

jest.mock('../../index-store/child-cache', () => ({
  dropChildMemoryIndex: jest.fn(),
}))

jest.mock('../admit', () => ({
  withAdmissionLock: jest.fn((_id: string, fn: () => Promise<unknown>) => fn()),
}))

jest.mock('../links', () => ({
  linkBothWays: jest.fn(),
}))

import { staleMoveSkipReason, supersedeStaleMemoriesOnHost } from '../staleness-writes'
import { memoryIndex } from '../../index-store'
import { dropChildMemoryIndex } from '../../index-store/child-cache'
import { invalidateFrozenArchive } from '../../recall/archive'
import { publishRealtime } from '@/lib/realtime/bus'
import { linkBothWays } from '../links'
import { getRepositories } from '@/lib/repositories/factory'
import type { Memory } from '@/lib/schemas/types'

const HOLDER = 'holder-mara'

function row(id: string, overrides: Partial<Memory> = {}): Memory {
  return { id, characterId: HOLDER, summary: id, source: 'AUTO', tier: 'hot', ...overrides } as unknown as Memory
}

describe('staleMoveSkipReason', () => {
  const by = row('told')
  it('allows a hot extracted row under a hot superseder', () => {
    expect(staleMoveSkipReason(HOLDER, 'stale', row('stale'), by)).toBeNull()
  })

  it.each([
    ['missing', undefined, by],
    ['other-holder', row('stale', { characterId: 'someone-else' }), by],
    ['already-cold', row('stale', { tier: 'cold' }), by],
    ['not-extracted', row('stale', { source: 'MANUAL' }), by],
    ['not-extracted', row('stale', { source: 'CONSOLIDATED' }), by],
    ['keystone', row('stale', { keystone: true }), by],
    ['superseder-missing', row('stale'), undefined],
    ['superseder-cold', row('stale'), row('told', { tier: 'cold' })],
  ])('refuses: %s', (reason, stale, superseder) => {
    expect(staleMoveSkipReason(HOLDER, 'stale', stale as Memory | undefined, superseder as Memory | undefined)).toBe(reason)
  })
})

describe('supersedeStaleMemoriesOnHost', () => {
  const findByIds = jest.fn()
  const findIdsLinkingTo = jest.fn()
  const removeRelatedMemoryIds = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getRepositories).mockReturnValue({ memories: { findByIds, findIdsLinkingTo, removeRelatedMemoryIds } } as never)
    findByIds.mockResolvedValue([row('stale'), row('told')])
    findIdsLinkingTo.mockResolvedValue([{ id: 'linker', relatedMemoryIds: ['stale', 'kept'] }])
  })

  it('moves the stale row cold under its superseder and re-aims links at it', async () => {
    const result = await supersedeStaleMemoriesOnHost({
      characterId: HOLDER,
      moves: [{ staleId: 'stale', supersededById: 'told', why: 'told at dinner' }],
    })
    expect(result).toEqual({ superseded: ['stale'], skipped: [] })
    expect(memoryIndex.setTier).toHaveBeenCalledWith(HOLDER, ['stale'], 'cold', { supersededById: 'told' })
    expect(removeRelatedMemoryIds).toHaveBeenCalledWith(HOLDER, 'linker', ['stale'])
    expect(linkBothWays).toHaveBeenCalledWith(HOLDER, 'linker', ['told'])
    expect(invalidateFrozenArchive).toHaveBeenCalledWith(HOLDER)
    expect(publishRealtime).toHaveBeenCalledWith('memories')
    expect(jest.mocked(dropChildMemoryIndex).mock.calls).toEqual([[HOLDER]])
  })

  it('skips a move the rows no longer allow, and touches no cache', async () => {
    findByIds.mockResolvedValue([row('stale', { keystone: true }), row('told')])
    const result = await supersedeStaleMemoriesOnHost({ characterId: HOLDER, moves: [{ staleId: 'stale', supersededById: 'told' }] })
    expect(result).toEqual({ superseded: [], skipped: [{ staleId: 'stale', reason: 'keystone' }] })
    expect(memoryIndex.setTier).not.toHaveBeenCalled()
    expect(invalidateFrozenArchive).not.toHaveBeenCalled()
    expect(dropChildMemoryIndex).not.toHaveBeenCalled()
  })

  it('never retires a row under one that went cold in the same request', async () => {
    findByIds.mockResolvedValue([row('a'), row('b')])
    findIdsLinkingTo.mockResolvedValue([])
    const result = await supersedeStaleMemoriesOnHost({
      characterId: HOLDER,
      moves: [{ staleId: 'a', supersededById: 'b' }, { staleId: 'b', supersededById: 'a' }],
    })
    expect(result.superseded).toEqual(['a'])
    expect(result.skipped).toEqual([{ staleId: 'b', reason: 'superseder-cold' }])
  })
})
