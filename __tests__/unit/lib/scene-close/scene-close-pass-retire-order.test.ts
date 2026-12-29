/**
 * The scene-close pass admits the close's memories first and retires the
 * automatic episodes after, per holder (H2, 4.19.0 bug hunt):
 *   - admission searches past the doomed episodes, so a close memory never
 *     folds into a row the same job deletes;
 *   - a holder who got no close memory (unticked, or archived) keeps theirs;
 *   - when nothing was admitted (nothing set up to embed with) nothing is
 *     retired and the episode cursor is left.
 *   - a close that is to be tried again retires nothing: scene-close-cursor.integration.test.ts.
 * The cursor's move against a real instance: scene-close-cursor.integration.test.ts.
 * And it never takes a per-turn EVENT memory for an episode (H3).
 */
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/memory/admission', () => ({
  admitConfirmedText: jest.fn(),
  admissionInserted: (outcome: { action: { kind: string } }) => outcome.action.kind === 'insert',
}))
jest.mock('@/lib/memory/retire', () => ({ retireMemories: jest.fn() }))
jest.mock('@/lib/memory/extraction/fragments', () => ({ linkFragments: jest.fn(async () => 0) }))
jest.mock('@/lib/memory/extraction/cursors', () => ({ liveCursorStore: jest.fn(), memoryCursorStore: jest.fn() }))
jest.mock('@/lib/scene-close/stretch', () => ({
  loadChatLedgerView: jest.fn(),
  closeEndIndex: (messages: Array<{ id: string }>, close: { throughMessageId: string } | null) =>
    close ? messages.findIndex(m => m.id === close.throughMessageId) : -1,
}))
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { runSceneClosePass } from '@/lib/scene-close/pass'
import { getRepositories } from '@/lib/repositories/factory'
import { admitConfirmedText } from '@/lib/memory/admission'
import { retireMemories } from '@/lib/memory/retire'
import { linkFragments } from '@/lib/memory/extraction/fragments'
import { liveCursorStore } from '@/lib/memory/extraction/cursors'
import { loadChatLedgerView } from '@/lib/scene-close/stretch'
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/extraction/parse'
import type { Memory } from '@/lib/schemas/types'

const JOB = { id: 'job-1', attempts: 1, createdAt: '2026-12-01T10:05:00.000Z' }

const mem = (id: string, extra: Partial<Memory>): Memory =>
  ({ id, kind: 'episodic', source: 'AUTO', relatedMemoryIds: [], keywords: [AUTOMATIC_EPISODE_KEYWORD], ...extra } as Memory)

describe('runSceneClosePass: admit first, then retire per holder', () => {
  const messages = ['s1', 's2', 's3'].map((id, i) => ({ id, createdAt: new Date(Date.UTC(2026, 11, 1, 10, i)).toISOString() }))
  const close = {
    id: 'close-1', chatId: 'chat-1', seq: 1, kind: 'filed', throughMessageId: 's3', throughAt: messages[2].createdAt,
    record: [{ text: 'Odile and Bram quarrel at the lighthouse.', lead: 'Quarrel', firstMessageId: 's1', lastMessageId: 's3', witnessCharacterIds: ['char-a'] }],
  }
  const episodeA = mem('episode-a', { characterId: 'char-a', sourceMessageId: 's3' })
  const episodeB = mem('episode-b', { characterId: 'char-b', sourceMessageId: 's3' })
  const turnEventA = mem('turn-event-a', { characterId: 'char-a', sourceMessageId: 's2', keywords: ['past', 'scope: narrow', 'history'] })
  const order: string[] = []
  let retiredIds: string[]
  let advance: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    retiredIds = []
    order.length = 0
    advance = jest.fn(async (_pass: string, messageId: string) => messageId)
    jest.mocked(liveCursorStore).mockReturnValue({ advance } as never)
    jest.mocked(loadChatLedgerView).mockResolvedValue({ chat: { id: 'chat-1', chatType: 'salon', projectId: null }, messages, closes: [close] } as never)
    jest.mocked(getRepositories).mockReturnValue({
      chatSceneCloses: { findById: jest.fn(async () => close) },
      memories: { findStoredRowsByChatId: jest.fn(async () => [episodeA, episodeB, turnEventA]) },
    } as never)
    jest.mocked(retireMemories).mockImplementation(async (ids: readonly string[]) => {
      order.push('retire')
      retiredIds.push(...ids)
      return { retired: ids.length } as never
    })
  })

  it('admits before retiring, and admission searches past the doomed episodes', async () => {
    jest.mocked(admitConfirmedText).mockImplementation(async () => {
      order.push('admit')
      return { kind: 'admitted', outcome: { action: { kind: 'insert' } }, memory: mem('new-a', { characterId: 'char-a', keywords: [] }) } as never
    })
    const result = await runSceneClosePass('close-1', JOB)
    expect(order).toEqual(['admit', 'retire'])
    const opts = jest.mocked(admitConfirmedText).mock.calls[0][3] as { searchPast?: string[] }
    expect(opts.searchPast).toEqual(expect.arrayContaining(['episode-a', 'episode-b']))
    expect(result.admitted).toBe(1)
    expect(retiredIds).toContain('episode-a')
    expect(linkFragments).toHaveBeenCalled()
    // The forward-only door, never a bare cursor write (#1123).
    expect(liveCursorStore).toHaveBeenCalledWith('chat-1')
    expect(advance.mock.calls).toEqual([['episode-fold', 's3', ['s1', 's2', 's3']]])
  })

  it('keeps the episodes of a holder who got no close memory', async () => {
    jest.mocked(admitConfirmedText).mockResolvedValue({ kind: 'admitted', outcome: { action: { kind: 'insert' } }, memory: mem('new-a', { characterId: 'char-a', keywords: [] }) } as never)
    await runSceneClosePass('close-1', JOB)
    expect(retiredIds).toEqual(['episode-a'])
  })

  it('never retires a per-turn EVENT memory inside the stretch', async () => {
    jest.mocked(admitConfirmedText).mockResolvedValue({ kind: 'admitted', outcome: { action: { kind: 'insert' } }, memory: mem('new-a', { characterId: 'char-a', keywords: [] }) } as never)
    await runSceneClosePass('close-1', JOB)
    expect(retiredIds).not.toContain('turn-event-a')
  })

  it('retires nothing and leaves the cursor when every admission fails', async () => {
    jest.mocked(admitConfirmedText).mockResolvedValue({ kind: 'dropped', reason: 'No embedding profile configured' })
    const result = await runSceneClosePass('close-1', JOB)
    expect(result.admitted).toBe(0)
    expect(retireMemories).not.toHaveBeenCalled()
    expect(advance).not.toHaveBeenCalled()
  })

  it('links fragments only to an inserted memory, not to a row it reinforced', async () => {
    jest.mocked(admitConfirmedText).mockResolvedValue({ kind: 'admitted', outcome: { action: { kind: 'reinforce' } }, memory: mem('older', { characterId: 'char-a', keywords: [] }) } as never)
    await runSceneClosePass('close-1', JOB)
    expect(linkFragments).not.toHaveBeenCalled()
  })
})
