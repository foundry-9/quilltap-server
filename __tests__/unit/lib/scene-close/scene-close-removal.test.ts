/**
 * Removing a scene close (#677, #678):
 *   - removal is refused (409) while the close's own memory job is queued or
 *     running, and then nothing is retired, reset or deleted;
 *   - when the episode cursor is at or before the close's end it moves back
 *     to the previous close (the spec's reset);
 *   - when the cursor has read past the close it stays, and one ranged
 *     episode job is queued for the removed stretch alone, after the row is
 *     gone, skipping the holders who still keep their episodes there;
 *   - the ranged run reads only the stretch through an in-memory cursor and
 *     never touches the chat's own;
 *   - the episode pass writes nothing for a skipped holder.
 */
import { removeLatestClose, SceneCloseError } from '@/lib/scene-close/service'
import { runRemovedStretchEpisodes, holdersKeepingEpisodes } from '@/lib/scene-close/pass'
import { episodeFoldPass } from '@/lib/memory/extraction/passes/episode-fold'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'
import { enqueueMemoryExtraction, isSceneCloseJobInFlight } from '@/lib/background-jobs/queue-service'
import { retireMemories } from '@/lib/memory/retire'
import { runFoldPass } from '@/lib/memory/extraction/fold'
import { loadChatLedgerView } from '@/lib/scene-close/stretch'
import type { ExtractionContext } from '@/lib/memory/extraction/context'
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/extraction/parse'
import type { Memory } from '@/lib/schemas/types'
import type { TranscriptWindow } from '@/lib/memory/extraction/window'

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueMemoryExtraction: jest.fn(),
  isSceneCloseJobInFlight: jest.fn(),
}))
jest.mock('@/lib/memory/retire', () => ({ retireMemories: jest.fn() }))
jest.mock('@/lib/memory/extraction/fold', () => ({ runFoldPass: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/scene-close/stretch', () => ({
  ...jest.requireActual('@/lib/scene-close/stretch'),
  loadChatLedgerView: jest.fn(),
}))
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const ids = Array.from({ length: 12 }, (_, i) => `m${i + 1}`)
const messages = ids.map((id, i) => ({ id, type: 'message', createdAt: new Date(Date.UTC(2026, 11, 1, 10, i)).toISOString() }))

const closeAt = (id: string, seq: number, through: string) => ({
  id, chatId: 'chat-1', seq, kind: 'filed' as const, throughMessageId: through,
  throughAt: messages[ids.indexOf(through)].createdAt, record: [], title: 'A scene',
})
// The previous close ends at m2; the removed one covers m3..m6.
const previous = closeAt('close-0', 1, 'm2')
const latest = closeAt('close-1', 2, 'm6')

const mem = (id: string, extra: Partial<Memory>): Memory =>
  ({ id, kind: 'episodic', source: 'AUTO', relatedMemoryIds: [], keywords: [AUTOMATIC_EPISODE_KEYWORD], ...extra } as Memory)

// The close retired Odile's episode in the stretch; Bram got no close memory and kept his.
const closeMemoryA = mem('close-mem-a', { characterId: 'char-a', sourceMessageId: 'm6', sceneCloseId: 'close-1', keywords: [] })
const keptEpisodeB = mem('episode-b', { characterId: 'char-b', sourceMessageId: 'm5' })
const laterEpisodeA = mem('later-a', { characterId: 'char-a', sourceMessageId: 'm9' })

describe('removeLatestClose', () => {
  let order: string[]
  let cursor: string | null
  let fake: FakeRepositories
  let repos: FakeRepositories['mocks']
  const seatOf = (connectionProfileId: string) => ({ id: connectionProfileId, type: 'CHARACTER', controlledBy: 'llm', status: 'active', connectionProfileId })

  beforeEach(() => {
    jest.clearAllMocks()
    order = []
    cursor = 'm9'
    fake = useFakeRepositories({
      memories: {
        findByChatId: async () => [closeMemoryA, keptEpisodeB, laterEpisodeA],
        findStoredRowsByChatId: async () => [closeMemoryA, keptEpisodeB, laterEpisodeA] as never,
      },
      connections: { findAllOrThrow: async () => [{ id: 'profile-0' }, { id: 'profile-1' }] as never },
      memoryExtractionCursors: {
        findCursor: async () => cursor,
        setCursor: async () => { order.push('setCursor'); return null },
        clearCursor: async () => { order.push('clearCursor'); return true },
      },
      chatSceneCloses: { delete: async () => { order.push('delete'); return true } },
    })
    repos = fake.mocks
    jest.mocked(loadChatLedgerView).mockResolvedValue({
      chat: { id: 'chat-1', participants: [seatOf('gone'), seatOf('profile-1')] }, messages, closes: [previous, latest], seats: [], heard: new Map(),
    } as never)
    jest.mocked(isSceneCloseJobInFlight).mockResolvedValue(false)
    jest.mocked(retireMemories).mockImplementation(async () => { order.push('retire'); return { retired: 1 } as never })
    jest.mocked(enqueueMemoryExtraction).mockImplementation(async () => { order.push('enqueue'); return 'job-1' })
  })

  it('refuses with a 409 while the close\'s memory job is in flight, and changes nothing (#678)', async () => {
    jest.mocked(isSceneCloseJobInFlight).mockResolvedValue(true)
    const attempt = removeLatestClose('chat-1', 'close-1')
    await expect(attempt).rejects.toBeInstanceOf(SceneCloseError)
    await expect(attempt).rejects.toMatchObject({ status: 409 })
    expect(isSceneCloseJobInFlight).toHaveBeenCalledWith('chat-1', 'close-1')
    expect(order).toEqual([])
  })

  it('leaves a cursor that has read past the close, and queues one ranged job for the stretch after the row is gone (#677)', async () => {
    await removeLatestClose('chat-1', 'close-1')
    expect(repos.memoryExtractionCursors.setCursor).not.toHaveBeenCalled()
    expect(repos.memoryExtractionCursors.clearCursor).not.toHaveBeenCalled()
    expect(retireMemories).toHaveBeenCalledWith(['close-mem-a'], { reason: 'scene-close-removed' })
    expect(order).toEqual(['retire', 'delete', 'enqueue'])
    expect(enqueueMemoryExtraction).toHaveBeenCalledTimes(1)
    expect(jest.mocked(enqueueMemoryExtraction).mock.calls[0][0]).toMatchObject({
      chatId: 'chat-1',
      pass: 'episode-fold',
      connectionProfileId: 'profile-1',
      backfill: true,
      episodeRange: { sceneCloseId: 'close-1', afterMessageId: 'm2', throughMessageId: 'm6', skipCharacterIds: ['char-b'] },
    })
  })

  it('reads the stretch again on the default profile when no seat has a live one', async () => {
    repos.connections.findAllOrThrow.mockResolvedValue([{ id: 'profile-0' }, { id: 'profile-1', isDefault: true }] as never)
    jest.mocked(loadChatLedgerView).mockResolvedValue({
      chat: { id: 'chat-1', participants: [seatOf('gone')] }, messages, closes: [previous, latest], seats: [], heard: new Map(),
    } as never)
    await removeLatestClose('chat-1', 'close-1')
    expect(jest.mocked(enqueueMemoryExtraction).mock.calls[0][0]).toMatchObject({ connectionProfileId: 'profile-1' })
  })

  it('changes nothing when the profiles cannot be read', async () => {
    fake.failReads('connections', 'findAllOrThrow')
    await expect(removeLatestClose('chat-1', 'close-1')).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect(order).toEqual([])
  })

  it('moves a cursor at the close\'s end back to the previous close and queues nothing', async () => {
    cursor = 'm6'
    await removeLatestClose('chat-1', 'close-1')
    expect(repos.memoryExtractionCursors.setCursor).toHaveBeenCalledWith('chat-1', 'episode-fold', 'm2')
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled()
  })

  it('clears the cursor when the removed close was the first', async () => {
    cursor = null
    jest.mocked(loadChatLedgerView).mockResolvedValue({
      chat: { id: 'chat-1', participants: [] }, messages, closes: [latest], seats: [], heard: new Map(),
    } as never)
    await removeLatestClose('chat-1', 'close-1')
    expect(repos.memoryExtractionCursors.clearCursor).toHaveBeenCalledWith('chat-1', 'episode-fold')
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled()
  })
})

describe('holdersKeepingEpisodes', () => {
  it('names only holders with an automatic episode inside the stretch, never a close memory\'s holder', () => {
    const stretch = new Set(['m3', 'm4', 'm5', 'm6'])
    const before = new Set(['m1', 'm2'])
    expect(holdersKeepingEpisodes([closeMemoryA, keptEpisodeB, laterEpisodeA], stretch, before)).toEqual(['char-b'])
  })
})

describe('runRemovedStretchEpisodes', () => {
  const range = { sceneCloseId: 'close-1', afterMessageId: 'm2', throughMessageId: 'm6', skipCharacterIds: ['char-b'] }
  const liveCursors = { read: jest.fn(), advance: jest.fn(), clear: jest.fn() }
  const ctx = { chat: { id: 'chat-1' }, cursors: liveCursors, messages: async () => messages } as unknown as ExtractionContext
  let closes: unknown[]
  let cursor: string | null

  beforeEach(() => {
    jest.clearAllMocks()
    closes = [previous]
    cursor = 'm9'
    useFakeRepositories({
      chatSceneCloses: { findByChatId: async () => closes as never },
      memoryExtractionCursors: { findCursor: async () => cursor },
    })
    jest.mocked(runFoldPass).mockImplementation(async (c: ExtractionContext) => {
      // What a fold run does with the cursor it is handed.
      await c.cursors.advance('episode-fold', 'm6')
      return { cursorAdvancedTo: 'm6', slices: 1, slicesDeferred: 0 } as never
    })
  })

  it('reads only the stretch, through its own cursor, skipping the kept holders', async () => {
    await runRemovedStretchEpisodes(ctx, range)
    expect(runFoldPass).toHaveBeenCalledTimes(1)
    const [ranged, pass, input] = jest.mocked(runFoldPass).mock.calls[0]
    expect(pass).toBe('episode-fold')
    expect(input.windowMessages.map(m => m.id)).toEqual(['m3', 'm4', 'm5', 'm6'])
    expect([...(input.skipHolderIds ?? [])]).toEqual(['char-b'])
    expect((await ranged.cursors.read('episode-fold')).afterMessageId).toBe('m6')
    expect(liveCursors.advance).not.toHaveBeenCalled()
  })

  it('does nothing when a new close covers the stretch again', async () => {
    closes = [previous, closeAt('close-2', 2, 'm4')]
    expect((await runRemovedStretchEpisodes(ctx, range)).skippedReason).toBe('closed-again')
    expect(runFoldPass).not.toHaveBeenCalled()
  })

  it('does nothing when the chat\'s cursor has moved back over the stretch', async () => {
    cursor = 'm4'
    expect((await runRemovedStretchEpisodes(ctx, range)).skippedReason).toBe('cursor-behind')
    expect(runFoldPass).not.toHaveBeenCalled()
  })

  it('does nothing when a bounding message is gone', async () => {
    expect((await runRemovedStretchEpisodes(ctx, { ...range, throughMessageId: 'gone' })).skippedReason).toBe('range-gone')
    expect(runFoldPass).not.toHaveBeenCalled()
  })
})

describe('episodeFoldPass skipHolderIds', () => {
  const member = (characterId: string) => ({ characterId, participantId: `p-${characterId}`, present: true })
  const ctx = {
    chat: { id: 'chat-1', participants: [] },
    cast: new Map([['char-a', member('char-a')], ['char-b', member('char-b')]]),
    clock: { timelineMode: 'realtime' },
  } as unknown as ExtractionContext
  const window = {
    kind: 'stretch',
    messages: [{ id: 'm3', createdAt: messages[2].createdAt }],
    rendered: [{ speaker: 'Odile', content: 'The tide is turning.', createdAt: messages[2].createdAt }],
    nowIso: messages[2].createdAt,
    startIso: messages[2].createdAt,
  } as unknown as TranscriptWindow

  it('gives a skipped holder no episode', async () => {
    const calls = await episodeFoldPass({ skipHolderIds: new Set(['char-b']) }).calls(ctx, window)
    expect(calls).toHaveLength(1)
    expect(calls[0].holders.map(h => h.characterId)).toEqual(['char-a'])
  })

  it('makes no call when every holder is skipped', async () => {
    expect(await episodeFoldPass({ skipHolderIds: new Set(['char-a', 'char-b']) }).calls(ctx, window)).toEqual([])
  })
})
