/**
 * The extraction context, end to end against mocked repositories (memory
 * refactor §3.7):
 *
 *  (a) `buildExtractionContext` once per unit of work — a three-character
 *      turn hydrates each character once, however many passes read it.
 *  (b) Carina memories carry the project id, with the `carina` provenance
 *      (bug 222).
 *  (c) The episode pass receives the uncensored fallback on an Unmoderated
 *      chat (bug 213).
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

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}))

jest.mock('@/lib/memory/admission', () => {
  const admitCandidate = jest.fn()
  const { admissionHalves } = require('../../../../helpers/admission-mock')
  return { ...jest.requireActual('@/lib/memory/admission'), admitCandidate, ...admissionHalves(admitCandidate) }
})

jest.mock('@/lib/memory/settings', () => ({
  readExtractionSettings: jest.fn(),
}))

jest.mock('@/lib/memory/time/calendar-refresh', () => ({
  refreshMemoryTimeZone: jest.fn(async () => 'UTC'),
}))

jest.mock('@/lib/chat/speaker-names', () => ({
  ...jest.requireActual('@/lib/chat/speaker-names'),
  loadSpeakerNames: jest.fn(async () => new Map([
    ['p-amy', 'Amy'],
    ['p-ben', 'Ben'],
    ['p-cleo', 'Cleo'],
  ])),
}))

jest.mock('@/lib/memory/cheap-llm-tasks/canon', () => ({
  loadCanonForSelfWithCommonplace: jest.fn(async () => ({ source: 'none' })),
  loadCanonForObserverAboutSubject: jest.fn(async () => ({ source: 'none' })),
  renderSelfCanonBlock: jest.fn(() => 'SELF CANON'),
  renderOtherCanonBlock: jest.fn(() => 'OTHER CANON'),
}))

jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(() => ({
    onDuty: true,
    routeDirect: false,
    failoverAllowed: true,
    source: 'test',
    desk: { textProfileId: null, imageProfileId: null },
  })),
}))

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
  getChatParallelCallsSettings: jest.fn(async () => ({ maxParallelCalls: 4 })),
}))

import { getRepositories } from '@/lib/repositories/factory'
import { getChatParallelCallsSettings, getInstanceSettings } from '@/lib/instance-settings'
import { readError } from '@/__tests__/helpers/sqlite-fault'
import { createCallGate } from '@/lib/utils/call-gate'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { admitCandidate } from '@/lib/memory/admission'
import { readExtractionSettings } from '@/lib/memory/settings'
import {
  buildExtractionContext,
  memoryCursorStore,
  runCarinaExtraction,
  runFoldPass,
  runTurnExtraction,
} from '@/lib/memory/extraction'
import { summaryReaders } from '@/lib/chat/context/seat-reach'
import type { MemoryCandidate } from '@/lib/memory/candidate'
import type { MessageEvent } from '@/lib/schemas/types'

const PROFILE = { id: 'prof-1', provider: 'OPENAI', modelName: 'gpt-test', maxTokens: 8000 }

const CHARACTERS: Record<string, Record<string, unknown>> = {
  'char-amy': { id: 'char-amy', name: 'Amy', pronouns: null },
  'char-ben': { id: 'char-ben', name: 'Ben', pronouns: null },
  'char-cleo': { id: 'char-cleo', name: 'Cleo', pronouns: null },
  'char-ada': { id: 'char-ada', name: 'Ada', pronouns: null },
}

function seat(id: string, characterId: string) {
  return {
    id,
    type: 'CHARACTER',
    characterId,
    controlledBy: 'llm',
    isActive: true,
    status: 'active',
    hasHistoryAccess: true,
    displayOrder: 0,
    connectionProfileId: 'prof-1',
  }
}

function message(id: string, role: 'USER' | 'ASSISTANT', content: string, at: string, participantId?: string) {
  return { id, type: 'message', role, content, attachments: [], createdAt: at, ...(participantId ? { participantId } : {}) }
}

const THREE_SEAT_CHAT = {
  id: 'chat-1',
  chatType: 'salon',
  projectId: null,
  participants: [seat('p-amy', 'char-amy'), seat('p-ben', 'char-ben'), seat('p-cleo', 'char-cleo')],
}

const TURN_MESSAGES = [
  message('m-user', 'USER', 'Shall we open the vault?', '2026-10-12T10:00:00.000Z'),
  message('m-amy', 'ASSISTANT', 'I have the key.', '2026-10-12T10:00:01.000Z', 'p-amy'),
  message('m-ben', 'ASSISTANT', 'I will keep watch.', '2026-10-12T10:00:02.000Z', 'p-ben'),
  message('m-cleo', 'ASSISTANT', 'I brought the lantern.', '2026-10-12T10:00:03.000Z', 'p-cleo'),
]

type Repos = ReturnType<typeof makeRepos>

function makeRepos(chat: Record<string, unknown>, messages: unknown[], project: Record<string, unknown> | null = null) {
  return {
    disguiseTimeline: { findByChatId: async (): Promise<unknown[]> => [] },
    chats: {
      findById: jest.fn(async () => chat),
      getMessages: jest.fn(async () => messages),
      updateMessage: jest.fn(async () => undefined),
    },
    connections: {
      findById: jest.fn(async () => PROFILE),
      findAll: jest.fn(async () => [PROFILE]),
    },
    characters: { findById: jest.fn(async (id: string) => CHARACTERS[id] ?? null) },
    projects: { findById: jest.fn(async () => project) },
    memories: { findByCharacterAndSourceMessageIds: jest.fn(async () => []) },
    memoryExtractionCursors: {
      findCursor: jest.fn(async (): Promise<string | null> => null),
      setCursor: jest.fn(async () => undefined),
      clearCursor: jest.fn(async () => true),
    },
  }
}

let repos: Repos

function prime(chat: Record<string, unknown>, messages: unknown[], project: Record<string, unknown> | null = null): Repos {
  repos = makeRepos(chat, messages, project)
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  jest.mocked(getInstanceSettings).mockResolvedValue({ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST' } } as never)
  return repos
}

/** The model answers every call with one memory; the pass's own parser reads it. */
function answerWith(raw: unknown) {
  jest.mocked(executeCheapLLMTask).mockImplementation((async (
    _sel: unknown, _msgs: unknown, _user: unknown, parse: (raw: string) => unknown,
  ) => ({
    success: true,
    result: parse(JSON.stringify(raw)),
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  })) as never)
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(readExtractionSettings).mockImplementation((async () => ({
    memory: {
      extraction: {
        limits: { enabled: false, maxPerHour: 20, softStartFraction: 0.7, softFloor: 0.7 },
        mode: { otherPass: 'turn', perTurnOtherFloor: 0.75, foldCandidatesPerSubject: 3 },
      },
    },
    preferences: await getInstanceSettings(),
  })) as never)
  jest.mocked(admitCandidate).mockImplementation((async (candidate: MemoryCandidate) => ({
    action: { kind: 'insert' },
    memory: { id: `mem-${candidate.subject.holderId}` },
    novelDetails: [],
    linkedIds: [],
    trace: { thresholds: {}, assessments: [], embeddingAttempts: 1, orphansIgnored: 0, searchedK: 5, notes: [] },
  })) as never)
  answerWith([])
})

describe('buildExtractionContext once per unit of work', () => {
  it('hydrates each of three characters exactly once across the SELF and OTHER passes', async () => {
    prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    answerWith([{ content: 'Holds the vault key.', summary: 'Has the key', importance: 0.6 }])

    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    const result = await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })

    // Three SELF calls and three OTHER calls ran off the one context…
    expect(result.hadContributions).toBe(true)
    expect(jest.mocked(executeCheapLLMTask)).toHaveBeenCalledTimes(6)
    // …and every character was read from the repository once, not per pass.
    expect(repos.characters.findById).toHaveBeenCalledTimes(3)
    for (const id of ['char-amy', 'char-ben', 'char-cleo']) {
      expect(repos.characters.findById.mock.calls.filter(c => c[0] === id)).toHaveLength(1)
    }
    expect(repos.chats.findById).toHaveBeenCalledTimes(1)
    expect(repos.chats.getMessages).toHaveBeenCalledTimes(1)
  })

  it('takes the profile from an LLM seat when none is named', async () => {
    prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders })
    expect(repos.connections.findById).toHaveBeenCalledWith('prof-1')
    expect(ctx.route.connectionProfile).toBe(PROFILE)
  })
})

describe('the gate a unit of work makes its model calls through', () => {
  it('is as wide as the chat parallel-calls setting', async () => {
    prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    jest.mocked(getChatParallelCallsSettings).mockResolvedValueOnce({ maxParallelCalls: 3 })
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    expect(ctx.modelCalls.limit).toBe(3)
  })

  it('is as wide as the default when that setting cannot be read (S1.P14)', async () => {
    prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    jest.mocked(getChatParallelCallsSettings).mockRejectedValueOnce(readError('instance_settings'))
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    expect(ctx.modelCalls.limit).toBe(4)
  })

  it('is one lane for a rebuild of history, whatever the setting: the queue already runs those side by side', async () => {
    prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    jest.mocked(getChatParallelCallsSettings).mockResolvedValueOnce({ maxParallelCalls: 8 })
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1', backfill: true })
    expect(ctx.modelCalls.limit).toBe(1)
  })

  it('is the caller\'s own gate when one is handed in, and the setting is not read', async () => {
    prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    const gate = createCallGate(2)
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1', modelCalls: gate })
    expect(ctx.modelCalls).toBe(gate)
    expect(getChatParallelCallsSettings).not.toHaveBeenCalled()
  })
})

describe('Carina memories carry projectId (bug 222)', () => {
  const carinaMessage = {
    id: 'carina-1',
    type: 'message',
    role: 'ASSISTANT',
    systemSender: 'carina',
    content: 'The vault opens at midnight.',
    carinaMeta: { answererId: 'char-ada', question: 'When does the vault open?' },
    createdAt: '2026-10-12T10:00:00.000Z',
  } as unknown as MessageEvent

  it('admits the answerer\'s memory with the chat project and the carina provenance', async () => {
    prime(
      { id: 'chat-1', chatType: 'salon', projectId: 'proj-1', contextSummary: 'They found the map.', participants: [] },
      [carinaMessage],
      { id: 'proj-1', description: 'A heist in Edwardian London' },
    )
    answerWith([{ content: 'Told them the vault opens at midnight.', summary: 'Vault opens at midnight', importance: 0.6 }])

    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1', extraCharacterIds: ['char-ada'] })
    const result = await runCarinaExtraction(ctx, carinaMessage, 'char-ada')

    expect(result).not.toBeNull()
    expect(admitCandidate).toHaveBeenCalledTimes(1)
    const candidate = jest.mocked(admitCandidate).mock.calls[0][0]
    expect(candidate.provenance.projectId).toBe('proj-1')
    expect(candidate.provenance.pass).toBe('carina')
    expect(candidate.provenance.chatId).toBe('chat-1')
    expect(candidate.provenance.sourceMessageId).toBe('carina-1')
    // SELF only: about the answerer, nothing about the asker.
    expect(candidate.subject.holderId).toBe('char-ada')
    expect(candidate.subject.aboutId ?? null).toBeNull()
    expect(result!.createdIds).toEqual(['mem-char-ada'])

    // The project and the running summary ride in as orienting background.
    const prompt = (jest.mocked(executeCheapLLMTask).mock.calls[0][1] as Array<{ content: string }>)
      .map(m => m.content)
      .join('\n')
    expect(prompt).toContain('PROJECT: A heist in Edwardian London')
    expect(prompt).toContain('STORY SO FAR: They found the map.')
  })

  it('makes no memory of an answer that drew on a file closed to embedding', async () => {
    const marked = { ...carinaMessage, drewOnClosedFile: true } as MessageEvent
    prime({ id: 'chat-1', chatType: 'salon', projectId: null, participants: [] }, [marked])
    answerWith([{ content: 'Told them the vault opens at midnight.', summary: 'Vault opens at midnight', importance: 0.6 }])

    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1', extraCharacterIds: ['char-ada'] })
    expect(await runCarinaExtraction(ctx, marked, 'char-ada')).toBeNull()
    expect(admitCandidate).not.toHaveBeenCalled()
    expect(executeCheapLLMTask).not.toHaveBeenCalled()
  })

  it('marks autonomous-room provenance when the chat is autonomous', async () => {
    prime({ id: 'chat-1', chatType: 'autonomous', projectId: null, participants: [] }, [carinaMessage])
    answerWith([{ content: 'Told them the vault opens at midnight.', summary: 'Vault opens at midnight', importance: 0.6 }])

    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1', extraCharacterIds: ['char-ada'] })
    await runCarinaExtraction(ctx, carinaMessage, 'char-ada')

    const candidate = jest.mocked(admitCandidate).mock.calls[0][0]
    expect(candidate.provenance.witnessedContext).toBe('autonomous_room')
    expect(candidate.provenance.projectId).toBeNull()
  })
})

describe('the running summary is background only for a holder that may read it (#1092)', () => {
  const SUMMARY = 'STORY SO FAR: They planned the theft of the silver.'
  const joined = (id: string, characterId: string, at: string, hasHistoryAccess = false) =>
    ({ ...seat(id, characterId), createdAt: at, hasHistoryAccess })
  const PLAN = message('m-plan', 'USER', 'We take the silver on Friday.', '2026-10-12T09:00:00.000Z', 'p-amy')
  /** Amy was there from the start; Ben joined late without the history, Cleo late with it. */
  const chatWith = (extra: Record<string, unknown> = {}) => ({
    ...THREE_SEAT_CHAT,
    contextSummary: 'They planned the theft of the silver.',
    summaryAnchorMessageIds: ['m-plan'],
    participants: [
      joined('p-amy', 'char-amy', '2026-10-12T08:00:00.000Z'),
      joined('p-ben', 'char-ben', '2026-10-12T09:30:00.000Z'),
      joined('p-cleo', 'char-cleo', '2026-10-12T09:30:00.000Z', true),
    ],
    ...extra,
  })
  /** taskType:holder → whether that call's prompt carried the summary. */
  const summaryShown = () => Object.fromEntries(jest.mocked(executeCheapLLMTask).mock.calls.map(c => [
    `${String(c[4]).replace('memory-extraction-', '')}:${c[9]}`,
    (c[1] as Array<{ content: string }>).some(m => m.content.includes(SUMMARY)),
  ]))

  it('leaves it out of the late joiner\'s SELF and OTHER prompts and keeps the project', async () => {
    prime(chatWith({ projectId: 'proj-1' }), [PLAN, ...TURN_MESSAGES], { id: 'proj-1', description: 'A heist' })
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })
    expect(summaryShown()).toEqual({
      'self:char-amy': true, 'self:char-ben': false, 'self:char-cleo': true,
      'other:char-amy': true, 'other:char-ben': false, 'other:char-cleo': true,
    })
    for (const call of jest.mocked(executeCheapLLMTask).mock.calls) {
      expect((call[1] as Array<{ content: string }>).map(m => m.content).join('\n')).toContain('PROJECT: A heist')
    }
    expect(repos.chats.getMessages).toHaveBeenCalledTimes(1)
  })

  it('leaves the summary a fold just wrote out of the late joiner\'s fold OTHER prompt', async () => {
    jest.mocked(readExtractionSettings).mockImplementation((async () => ({
      memory: {
        extraction: {
          limits: { enabled: false, maxPerHour: 20, softStartFraction: 0.7, softFloor: 0.7 },
          mode: { otherPass: 'fold', perTurnOtherFloor: 0.75, foldCandidatesPerSubject: 3 },
        },
      },
      preferences: await getInstanceSettings(),
    })) as never)
    const rows = [PLAN, ...TURN_MESSAGES] as unknown as MessageEvent[]
    prime(chatWith({ contextSummary: null }), rows)
    const ctx = await buildExtractionContext('chat-1', 'u1', {
      summaryReaders,
      connectionProfileId: 'prof-1',
      messages: rows,
      chatContextSummary: 'They planned the theft of the silver.',
      cursors: memoryCursorStore('chat-1'),
    })
    await runFoldPass(ctx, 'other-fold', { windowMessages: rows.slice(1) })
    expect(summaryShown()).toEqual({ 'other:char-amy': true, 'other:char-ben': false, 'other:char-cleo': true })
  })

  it('keeps it when it covers nothing from before the join', async () => {
    prime(chatWith({ summaryAnchorMessageIds: ['m-user', 'm-amy'] }), [PLAN, ...TURN_MESSAGES])
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    expect((await ctx.orientingFor('char-ben')).chatContextSummary).toBe('They planned the theft of the silver.')
  })

  it('withholds it from a seat without the history when the transcript cannot be read', async () => {
    prime(chatWith(), [])
    repos.chats.getMessages.mockRejectedValue(new Error('unreadable'))
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    expect((await ctx.orientingFor('char-ben')).chatContextSummary).toBeNull()
    expect((await ctx.orientingFor('char-cleo')).chatContextSummary).toBe('They planned the theft of the silver.')
  })
})

describe('a character that joins in the middle of a turn without the history (#1103)', () => {
  const at = (id: string, characterId: string, createdAt: string, hasHistoryAccess: boolean) =>
    ({ ...seat(id, characterId), createdAt, hasHistoryAccess })
  /** Cleo sits down between Ben's line and her own. */
  const chatWith = (hasHistoryAccess: boolean) => ({
    ...THREE_SEAT_CHAT,
    participants: [
      at('p-amy', 'char-amy', '2026-10-12T09:00:00.000Z', false),
      at('p-ben', 'char-ben', '2026-10-12T09:00:00.000Z', false),
      at('p-cleo', 'char-cleo', '2026-10-12T10:00:02.500Z', hasHistoryAccess),
    ],
  })
  const promptsOf = (characterId: string) => jest.mocked(executeCheapLLMTask).mock.calls
    .filter(c => c[9] === characterId)
    .map(c => (c[1] as Array<{ content: string }>).map(m => m.content).join('\n'))

  it('is shown only what followed, and is not asked about those it did not hear', async () => {
    prime(chatWith(false), TURN_MESSAGES)
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })

    const cleo = promptsOf('char-cleo')
    expect(cleo).toHaveLength(1) // SELF alone: nobody else spoke once she was there
    expect(cleo[0]).toContain('I brought the lantern.')
    for (const line of ['Shall we open the vault?', 'I have the key.', 'I will keep watch.']) expect(cleo[0]).not.toContain(line)
    const amy = promptsOf('char-amy')
    expect(amy).toHaveLength(2)
    for (const prompt of amy) expect(prompt).toContain('I brought the lantern.')
  })

  it('is shown the whole turn when it was given the history', async () => {
    prime(chatWith(true), TURN_MESSAGES)
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })
    const cleo = promptsOf('char-cleo')
    expect(cleo).toHaveLength(2)
    for (const prompt of cleo) expect(prompt).toContain('I have the key.')
  })
})

describe('the episode pass receives the uncensored fallback (bug 213)', () => {
  const stretch = [
    message('f-1', 'USER', 'We should leave before dawn.', '2026-10-12T09:00:00.000Z', 'p-amy'),
    message('f-2', 'ASSISTANT', 'Then we leave before dawn.', '2026-10-12T09:01:00.000Z', 'p-ben'),
  ]

  async function episodeFallback(chat: Record<string, unknown>) {
    prime(chat, stretch)
    const ctx = await buildExtractionContext('chat-1', 'u1', {
      summaryReaders,
      connectionProfileId: 'prof-1',
      cursors: memoryCursorStore('chat-1'),
    })
    await runFoldPass(ctx, 'episode-fold', { windowMessages: stretch as unknown as MessageEvent[] })
    expect(executeCheapLLMTask).toHaveBeenCalledTimes(1)
    const call = jest.mocked(executeCheapLLMTask).mock.calls[0]
    expect(call[4]).toBe('fold-episode-extraction')
    return call[7] as { isDangerousChat?: boolean; conciergePolicy?: unknown } | undefined
  }

  it('passes isDangerousChat: true on an Unmoderated chat', async () => {
    const fallback = await episodeFallback({ ...THREE_SEAT_CHAT, conciergeMode: 'unmoderated' })
    expect(fallback).toBeDefined()
    expect(fallback!.isDangerousChat).toBe(true)
    expect(fallback!.conciergePolicy).toBeDefined()
  })

  it('passes isDangerousChat: false on a Moderated chat, whatever the classifier telemetry says', async () => {
    const fallback = await episodeFallback({ ...THREE_SEAT_CHAT, conciergeMode: 'moderated', isDangerousChat: true })
    expect(fallback!.isDangerousChat).toBe(false)
  })
})

describe('a reopened turn is read past its turn cursor (bug 245)', () => {
  // Amy answered and the turn closed (extracted, cursor at m-amy); a Skip then
  // let Ben answer, closing the same turn again.
  const REOPENED = [
    message('m-user', 'USER', 'Shall we open the vault?', '2026-10-12T10:00:00.000Z'),
    message('m-amy', 'ASSISTANT', 'I have the key.', '2026-10-12T10:00:01.000Z', 'p-amy'),
    message('m-ben', 'ASSISTANT', 'I will keep watch.', '2026-10-12T10:05:00.000Z', 'p-ben'),
  ]
  const NEXT_TURN = [
    message('m-user-2', 'USER', 'And now?', '2026-10-12T10:10:00.000Z'),
    message('m-cleo-2', 'ASSISTANT', 'Now we go.', '2026-10-12T10:10:01.000Z', 'p-cleo'),
  ]
  const callsOf = (taskType: string) =>
    jest.mocked(executeCheapLLMTask).mock.calls.filter(c => c[4] === taskType)
  const promptOf = (call: unknown[]) => (call[1] as Array<{ content: string }>).map(m => m.content).join('\n')

  it('extracts SELF only for the new speaker; the earlier speaker observes only the new line', async () => {
    prime(THREE_SEAT_CHAT, REOPENED)
    repos.memoryExtractionCursors.findCursor.mockResolvedValue('m-amy')
    answerWith([{ content: 'Keeps watch.', summary: 'Keeps watch', importance: 0.6 }])

    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })

    const self = callsOf('memory-extraction-self')
    expect(self).toHaveLength(1)
    expect(self[0][9]).toBe('char-ben')
    expect(promptOf(self[0])).toContain('EARLIER IN THIS TURN')

    // Amy observes Ben's new line (context: her own); Ben, new to the turn, observes all of it.
    const other = callsOf('memory-extraction-other')
    expect(other.map(c => c[9]).sort()).toEqual(['char-amy', 'char-ben'])
    const amyView = promptOf(other.find(c => c[9] === 'char-amy')!)
    const benView = promptOf(other.find(c => c[9] === 'char-ben')!)
    expect(amyView).toContain('EARLIER IN THIS TURN')
    expect(benView).not.toContain('EARLIER IN THIS TURN')
    expect(benView).toContain('I have the key.')

    expect(repos.memoryExtractionCursors.setCursor).toHaveBeenCalledWith('chat-1', 'turn', 'm-ben', {
      advance: { readMessageIds: ['m-user', 'm-amy', 'm-ben'], turnOpenerMessageId: 'm-user' },
    })
  })

  it('a turn already read to its end extracts nothing', async () => {
    prime(THREE_SEAT_CHAT, REOPENED)
    repos.memoryExtractionCursors.findCursor.mockResolvedValue('m-ben')
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    const result = await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })
    expect(result.hadContributions).toBe(false)
    expect(executeCheapLLMTask).not.toHaveBeenCalled()
    expect(repos.memoryExtractionCursors.setCursor).not.toHaveBeenCalled()
  })

  it('a cursor in an earlier turn does not bound the next one', async () => {
    prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    repos.memoryExtractionCursors.findCursor.mockResolvedValue('some-earlier-line')
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })
    expect(callsOf('memory-extraction-self')).toHaveLength(3)
    expect(promptOf(callsOf('memory-extraction-self')[0])).not.toContain('EARLIER IN THIS TURN')
    expect(repos.memoryExtractionCursors.setCursor).toHaveBeenCalledWith('chat-1', 'turn', 'm-cleo', {
      advance: { readMessageIds: ['m-user', 'm-amy', 'm-ben', 'm-cleo'], turnOpenerMessageId: 'm-user' },
    })
  })

  it('a backfill reads the whole turn and never moves the cursor backwards', async () => {
    prime(THREE_SEAT_CHAT, [...REOPENED, ...NEXT_TURN])
    repos.memoryExtractionCursors.findCursor.mockResolvedValue('m-cleo-2')
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1', backfill: true })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })
    expect(callsOf('memory-extraction-self')).toHaveLength(2)
    expect(repos.memoryExtractionCursors.setCursor).not.toHaveBeenCalled()
  })

  it('a dry run neither reads nor moves the real cursor', async () => {
    prime(THREE_SEAT_CHAT, REOPENED)
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1', dryRun: true })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })
    expect(repos.memoryExtractionCursors.findCursor).not.toHaveBeenCalled()
    expect(repos.memoryExtractionCursors.setCursor).not.toHaveBeenCalled()
  })
})

describe('a disguised speaker in the turn transcript (disguises spec, rule 2)', () => {
  const orlov = {
    disguiseId: '22222222-2222-4222-8222-222222222222',
    name: 'Count Orlov',
    aliases: [],
    pronouns: { subject: 'he', object: 'him', possessive: 'his' },
    age: null,
    identity: null,
    description: null,
    physicalDescription: null,
    physicalPrompts: {},
    humanoid: true,
    wearerNotes: null,
    outfit: [],
    portraitImageId: null,
    source: null,
    takenAt: '2026-10-12T09:00:00.000Z',
  }
  const wearing = (knownTo: string[]) => ({
    id: '33333333-3333-4333-8333-333333333333',
    chatId: 'chat-1',
    participantId: 'p-amy',
    characterId: 'char-amy',
    entryIndex: 0,
    effectiveAt: '2026-10-12T09:00:00.000Z',
    kind: 'on',
    disguiseId: orlov.disguiseId,
    disguiseName: orlov.name,
    snapshot: orlov,
    announcement: 'swap',
    knownTo,
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: '2026-10-12T09:00:00.000Z',
  })

  async function transcriptsSeen(knownTo: string[]): Promise<string[]> {
    const r = prime(THREE_SEAT_CHAT, TURN_MESSAGES)
    r.disguiseTimeline = { findByChatId: jest.fn(async () => [wearing(knownTo)]) }
    answerWith([])
    const ctx = await buildExtractionContext('chat-1', 'u1', { summaryReaders, connectionProfileId: 'prof-1' })
    await runTurnExtraction(ctx, { turnOpenerMessageId: 'm-user' })
    return jest.mocked(executeCheapLLMTask).mock.calls.map(c => String((c[1] as Array<{ content: string }>)[1].content))
  }

  it('a stranger hears the wearer\'s line under the disguise\'s name; only the wearer\'s own calls name her', async () => {
    const seen = await transcriptsSeen([])
    expect(seen.filter(t => t.includes('Amy (the character) says'))).toHaveLength(2)
    expect(seen.filter(t => t.includes('Count Orlov (he/him/his) (the character) says'))).toHaveLength(4)
  })

  it('someone in on it hears "P (W in disguise)"', async () => {
    const seen = await transcriptsSeen(['p-ben'])
    expect(seen.filter(t => t.includes('Count Orlov (Amy in disguise)'))).toHaveLength(2)
  })
})
