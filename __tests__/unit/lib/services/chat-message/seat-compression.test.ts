/**
 * Compression reads what the seat it is for may read, and no more: both the
 * pass made on the spot and the one made in the background after a reply, whose
 * summary comes back in the seat's prompt as it stands. The look-up of a stored
 * summary reads the same lines, or none would be found as it was left, and lines would fall between the summary and the
 * window kept word for word.
 */

import { createMockCharacter, createMockChat } from '@/__tests__/unit/lib/fixtures/test-factories'
import { getRepositories } from '@/lib/repositories/factory'
import { applyContextCompression } from '@/lib/chat/context/compression'
import { WHISPER_MARK } from '@/lib/chat/context/whisper-privacy'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { buildMessageContext } from '@/lib/services/chat-message/context-builder.service'
import { buildSummaryContent, buildSummaryOpaqueContent } from '@/lib/services/librarian-notifications/writer'
import { getCachedCompression } from '@/lib/services/chat-message/compression-cache.service'
import { runPreContextPreCompute } from '@/lib/services/chat-message/pre-compute.service'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))
jest.mock('@/lib/memory/recall/search', () => ({
  searchRecall: jest.fn(async () => ({ candidates: [], ranked: [], strategy: 'text', trace: [] })),
}))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn().mockRejectedValue(new Error('none')),
}))
jest.mock('@/lib/post-office/mailbox', () => ({
  ...jest.requireActual('@/lib/post-office/mailbox'),
  collectUnalertedMail: jest.fn(async () => []),
}))

jest.mock('@/lib/chat/context/compression', () => ({
  ...jest.requireActual('@/lib/chat/context/compression'),
  applyContextCompression: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/compression-cache.service', () => ({
  getCachedCompression: jest.fn(),
  invalidateCompressionCache: jest.fn(),
}))

jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}))

const at = (second: number) => `2026-01-01T10:00:${String(second).padStart(2, '0')}.000Z`
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const [MARA, OLIN, PELL] = [id(70), id(80), id(90)]
/** Long enough that the history is over the small budget below. */
const long = (content: string) => `${content} ${'and so on '.repeat(120)}`

const seat = (seatId: string, characterId: string, controlledBy: string, more: object = {}) => ({
  id: seatId, type: 'CHARACTER', characterId, controlledBy, status: 'active', isActive: true, displayOrder: 0,
  hasHistoryAccess: true, createdAt: at(0), updatedAt: at(0), ...more,
})
const row = (n: number, role: string, content: string, participantId: string | null, extra: object = {}) =>
  ({ type: 'message', id: id(n), role, content: role === 'TOOL' ? content : long(content), participantId, createdAt: at(n), attachments: [], ...extra })

const ROWS = [
  row(1, 'USER', 'EARLY-1', PELL),
  row(2, 'USER', 'FACT', PELL, { isEstablishedFact: true }),
  row(3, 'USER', 'WHISPER-TO-OLIN', PELL, { targetParticipantIds: [OLIN] }),
  row(4, 'ASSISTANT', 'WHISPER-BACK', OLIN, { targetParticipantIds: [PELL] }),
  row(5, 'ASSISTANT', 'OLINS-RECALL', null, { systemSender: 'commonplaceBook', systemKind: 'consolidated', targetParticipantIds: [OLIN] }),
  row(6, 'TOOL', JSON.stringify({ tool: 'rng', success: true, result: 'EARLY-ROLL' }), null),
  row(7, 'ASSISTANT', 'EARLY-2', OLIN),
  row(20, 'USER', 'WHISPER-TO-MARA', PELL, { targetParticipantIds: [MARA] }),
  ...Array.from({ length: 10 }, (_, i) => row(21 + i, i % 2 ? 'ASSISTANT' : 'USER', `LATER-${i}`, i % 2 ? OLIN : PELL)),
]
const HIDDEN = ['WHISPER-TO-OLIN', 'WHISPER-BACK', 'OLINS-RECALL']
// An old tool result is cut to a stub that names its tool.
const BEFORE_JOINING = ['EARLY-1', 'rng', 'EARLY-2']
const newcomer = { hasHistoryAccess: false, createdAt: at(15) }

/** A repository whose lists are empty and whose single reads find nothing. */
const emptyRepo = () => new Proxy({}, {
  get: (_target, name) => {
    if (name === 'then') return undefined
    const lists = /^(findBy.*(s|Id)|findAll|findPending|findConsumed|findHot|list|search)/.test(String(name))
    return jest.fn(async () => (lists && !/^findById(Raw)?$/.test(String(name)) ? [] : null))
  },
})


const CAST = new Map([
  ['char-a', createMockCharacter({ id: 'char-a', name: 'Mara' })],
  ['char-b', createMockCharacter({ id: 'char-b', name: 'Olin' })],
  ['char-u', createMockCharacter({ id: 'char-u', name: 'Pell' })],
])
const seats = (mara: object) => [seat(MARA, 'char-a', 'llm', mara), seat(OLIN, 'char-b', 'llm'), seat(PELL, 'char-u', 'user')]

async function build(rows: object[], mara: object = {}, options: object = {}, chat: object = {}) {
  const character = CAST.get('char-a')!
  const all = CAST
  const special: Record<string, unknown> = {
    characters: {
      findById: async (c: string) => all.get(c) ?? null,
      findByIdRaw: async (c: string) => all.get(c) ?? null,
      findByIds: async () => [...all.values()],
      findAll: async () => [...all.values()],
    },
    chats: { getMessages: async () => rows, findById: async () => null, update: async () => null, addMessage: async () => null },
  }
  const repos = new Proxy(special, { get: (target, name) => target[name as string] ?? (target[name as string] = emptyRepo()) })
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  const participants = seats(mara)
  return buildMessageContext({
    repos, userId: 'u', character, characterParticipant: participants[0],
    chat: createMockChat({ id: id(50), participants: participants as never, contextSummary: null, messageCount: rows.length, ...chat }),
    connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'gpt-4o', maxContext: 6000, parameters: { max_tokens: 1000 } },
    userCharacter: { name: 'Pell', description: '' }, isMultiCharacter: true, participantCharacters: all,
    roleplayTemplate: null, chatSettings: null, isContinueMode: true,
    contextCompressionSettings: { enabled: true, windowSize: 3, compressionTargetTokens: 800, systemPromptTargetTokens: 1000 },
    cheapLLMSelection: { provider: 'OPENAI', modelName: 'm' },
    ...options,
  } as never, rows as never, [])
}

const textOf = (messages: ReadonlyArray<{ content: string }>) => messages.map(m => m.content).join('\n')

/** The lines and the scope the turn looks a stored summary up by. */
async function lookedUpBy(rows: object[], mara: object = {}, chat: object = {}) {
  await runPreContextPreCompute({
    chatId: id(50), userId: 'u', chat: createMockChat({ id: id(50), participants: seats(mara) as never, ...chat }), character: CAST.get('char-a'),
    characterParticipant: seat(MARA, 'char-a', 'llm', mara), isMultiCharacter: true, isContinueMode: true, content: '',
    participantCharacters: CAST, existingMessages: rows, compressionEnabled: true, bypassCompression: false, cheapLLMSelection: null,
    allProfiles: [], controller: { enqueue: jest.fn() }, encoder: new TextEncoder(),
  } as never).then(r => r.stopKeepAlive())
  const [, messages, scope, participantId] = jest.mocked(getCachedCompression).mock.calls.at(-1)!
  expect(participantId).toBe(MARA)
  return { messages, scope }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getCachedCompression).mockResolvedValue(undefined)
  jest.mocked(applyContextCompression).mockResolvedValue({ compressionApplied: true, compressedHistory: 'SUMMARY', warnings: [] })
})

describe('the background pass', () => {
  it('is given no whisper to another seat, and nobody else\'s recall', async () => {
    const given = textOf((await build(ROWS)).seatConversation.messages)
    for (const hidden of HIDDEN) expect(given).not.toContain(hidden)
    for (const heard of [...BEFORE_JOINING, 'WHISPER-TO-MARA', 'LATER-9']) expect(given).toContain(heard)
  })

  it('is given nothing from before a newcomer joined, but for what everybody knows', async () => {
    const given = textOf((await build(ROWS, newcomer)).seatConversation.messages)
    for (const earlier of [...HIDDEN, ...BEFORE_JOINING]) expect(given).not.toContain(earlier)
    expect(given).toContain('FACT')
    expect(given).toContain('LATER-0')
  })

  it.each([['a seat that reads everything', {}], ['a newcomer', newcomer]])('is looked up by the lines it was made with: %s', async (_name, mara) => {
    const { seatConversation } = await build(ROWS, mara)
    expect(await lookedUpBy(ROWS, mara)).toEqual({ messages: seatConversation.messages, scope: seatConversation.scope })
  })

  it('leaves no recent line out of both the summary and the window', async () => {
    // All but the window of three.
    const covered = (await build(ROWS)).seatConversation.messages.length - 3
    // More hidden rows build up, and three lines everyone hears.
    const later = [
      ...ROWS,
      row(31, 'USER', 'WHISPER-TO-OLIN', PELL, { targetParticipantIds: [OLIN] }),
      ...[32, 33, 34].map(n => row(n, 'USER', `NEW-${n}`, PELL)),
    ]
    const { formattedMessages } = await build(later, {}, {
      cachedCompression: { result: { compressionApplied: true, compressedHistory: 'SUMMARY', warnings: [] }, coveredCount: covered },
      connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'gpt-4o', maxContext: 8000, parameters: { max_tokens: 1000 } },
    })
    const sent = textOf(formattedMessages)
    expect(sent).toContain('SUMMARY')
    // The summary covers all but the last three lines it was made with.
    expect(sent).not.toContain('LATER-6')
    for (const line of ['LATER-7', 'LATER-8', 'LATER-9', 'NEW-32', 'NEW-33', 'NEW-34']) expect(sent).toContain(line)
  })
})

describe('the pass made on the spot', () => {
  it('gives a newcomer without the history no summary of what came before', async () => {
    await build(ROWS, newcomer)
    expect(applyContextCompression).toHaveBeenCalledTimes(1)
    const given = textOf(jest.mocked(applyContextCompression).mock.calls[0][0])
    for (const earlier of [...HIDDEN, ...BEFORE_JOINING]) expect(given).not.toContain(earlier)
    expect(given).toContain('LATER-0')
    // Framed once, by the turn.
    expect(given.match(/FACT/g)).toHaveLength(1)
  })

  it('gives a seat with the history all of it', async () => {
    await build(ROWS)
    const given = textOf(jest.mocked(applyContextCompression).mock.calls[0][0])
    for (const line of [...BEFORE_JOINING, 'LATER-0']) expect(given).toContain(line)
    for (const hidden of HIDDEN) expect(given).not.toContain(hidden)
  })
})

/**
 * The Librarian posts the running summary to the whole room, after the join,
 * so its own time says nothing of what it tells (#958). It is fold-newer than
 * every anchored row here.
 */
describe('the running summary', () => {
  const folded = [id(1), id(7), id(21), id(22), id(23)]
  const precis = row(40, 'ASSISTANT', '', null, {
    content: buildSummaryContent('PRECIS-OF-IT-ALL'), opaqueContent: buildSummaryOpaqueContent('PRECIS-OF-IT-ALL'),
    systemSender: 'librarian', systemKind: 'summary', summaryAnchor: { compactionGeneration: 1 },
  })
  const rows = [...ROWS, precis, row(41, 'USER', 'AFTER-THE-FOLD', PELL)]
  const roomy = {
    contextCompressionSettings: null,
    connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'gpt-4o', maxContext: 60000, parameters: { max_tokens: 1000 } },
  }
  const read = async (mara: object, anchors: string[] = folded, all: object[] = rows) => {
    const built = await build(all, mara, roomy, { summaryAnchorMessageIds: anchors })
    return { sent: textOf(built.formattedMessages), given: textOf(built.seatConversation.messages) }
  }
  const EARLIER = ['PRECIS-OF-IT-ALL', 'EARLY-1', 'EARLY-2']

  it('is withheld from a newcomer, who keeps every folded line it heard', async () => {
    const { sent, given } = await read(newcomer)
    for (const text of [sent, given]) {
      for (const earlier of EARLIER) expect(text).not.toContain(earlier)
      for (const heard of ['LATER-0', 'LATER-1', 'LATER-2', 'LATER-9', 'AFTER-THE-FOLD']) expect(text).toContain(heard)
    }
  })

  it('is withheld as well from one who joined after the fold', async () => {
    const { sent } = await read({ hasHistoryAccess: false, createdAt: at(41) }, folded, [...ROWS, { ...precis, createdAt: at(42) }, { ...rows.at(-1)!, createdAt: at(43) }])
    for (const earlier of [...EARLIER, 'LATER-9']) expect(sent).not.toContain(earlier)
    expect(sent).toContain('AFTER-THE-FOLD')
  })

  it('is withheld from a seat that left and came back', async () => {
    const moved = (n: number, toStatus: string) =>
      row(n, 'ASSISTANT', `MARA-${toStatus}`, null, { systemSender: 'host', systemKind: 'status-change', hostEvent: { participantId: MARA, toStatus } })
    const { sent } = await read(
      { hasHistoryAccess: false },
      folded,
      [...ROWS.slice(0, 7), moved(8, 'removed'), moved(19, 'active'), ...ROWS.slice(7), ...rows.slice(-2)],
    )
    for (const earlier of EARLIER) expect(sent).not.toContain(earlier)
    for (const heard of ['LATER-0', 'LATER-2', 'AFTER-THE-FOLD']) expect(sent).toContain(heard)
  })

  it('stands in for the folded lines for a seat that reads everything', async () => {
    const { sent } = await read({})
    expect(sent).toContain('PRECIS-OF-IT-ALL')
    for (const folded of ['EARLY-1', 'EARLY-2', 'LATER-0', 'LATER-2']) expect(sent).not.toContain(folded)
    expect(sent).toContain('LATER-3')
  })

  it('is given to a newcomer when it covers only what the newcomer heard', async () => {
    const { sent } = await read(newcomer, [id(21), id(22), id(23)])
    expect(sent).toContain('PRECIS-OF-IT-ALL')
    expect(sent).not.toContain('LATER-0')
  })

  it('is read the same way when a stored compression is looked up', async () => {
    const chat = { summaryAnchorMessageIds: folded }
    const { seatConversation } = await build(rows, newcomer, {}, chat)
    expect(await lookedUpBy(rows, newcomer, chat)).toEqual({ messages: seatConversation.messages, scope: seatConversation.scope })
  })
})

/** Each line of a compression request is its own speaker's (#1587). */
describe('who said what', () => {
  const FACT_BY_HOST = { systemSender: 'host', systemKind: 'established-fact', isEstablishedFact: true }
  const rows = [
    row(1, 'USER', 'PELL-SPEAKS', PELL),
    row(2, 'ASSISTANT', 'OLIN-SPEAKS', OLIN),
    row(3, 'ASSISTANT', 'MARA-SPEAKS', MARA),
    row(4, 'ASSISTANT', 'OLIN-WHISPERS', OLIN, { targetParticipantIds: [MARA] }),
    row(5, 'ASSISTANT', 'OLIN-TO-PELL', OLIN, { targetParticipantIds: [PELL] }),
    row(10, 'ASSISTANT', 'MARA-WHISPERS', MARA, { targetParticipantIds: [OLIN] }),
    row(6, 'ASSISTANT', 'STAFF-NOTE', null, { systemSender: 'host', systemKind: 'timestamp' }),
    row(7, 'ASSISTANT', 'STAFF-PICTURE', null, { systemSender: 'lantern', systemKind: 'image', attachments: ['pic'] }),
    row(8, 'TOOL', JSON.stringify({ tool: 'rng', success: true, result: 'A-ROLL' }), OLIN),
    row(9, 'ASSISTANT', 'HOST-FACT', null, FACT_BY_HOST),
    ...Array.from({ length: 6 }, (_, i) => row(20 + i, 'USER', `LATER-${i}`, PELL)),
  ]
  /** What the cheap model is sent, by the real pass over the lines each path hands it. */
  async function requestFor(path: 'background' | 'on the spot') {
    const { seatConversation } = await build(rows)
    const [lines, , options] = jest.mocked(applyContextCompression).mock.calls[0]
    const { loadSpeakerNames } = jest.requireActual('@/lib/chat/speaker-names')
    const participants = [seat(MARA, 'char-a', 'llm'), seat(OLIN, 'char-b', 'llm'), seat(PELL, 'char-u', 'user')]
    const speakerNames = path === 'background' ? await loadSpeakerNames({ id: id(50), participants }) : options.speakerNames
    jest.mocked(executeCheapLLMTask).mockResolvedValue({ success: true, result: { compressedText: 'S', originalTokens: 9, compressedTokens: 1 } } as never)
    await jest.requireActual('@/lib/chat/context/compression')
      .applyContextCompression(path === 'background' ? seatConversation.messages : lines, 'PROMPT', { ...options, windowSize: 1, speakerNames })
    const sent = jest.mocked(executeCheapLLMTask).mock.calls.at(-1)![1] as Array<{ content: string }>
    return { prompt: sent[0].content, text: sent[1].content }
  }

  it.each(['background', 'on the spot'] as const)('is told to the model by name: %s', async (path) => {
    const { text, prompt } = await requestFor(path)
    for (const line of [
      'Pell: PELL-SPEAKS', 'Olin: OLIN-SPEAKS', 'Mara: MARA-SPEAKS',
      `Olin: ${WHISPER_MARK} OLIN-WHISPERS`,
      'Mara: (you whispered this privately to Olin; no one else present heard it) MARA-WHISPERS', 'System: STAFF-NOTE', 'System: STAFF-PICTURE', 'System: [Tool Result: rng',
    ]) expect(text).toContain(line)
    expect(text).toContain('Established fact: ')
    expect(text).not.toContain('OLIN-TO-PELL')
    expect(prompt).toContain('Mara')
    expect(prompt).not.toContain('{{')
  })
})

/** A character can tell what it whispered from what it said aloud. */
describe('the seat\'s own whispers', () => {
  const ALOUD = row(51, 'ASSISTANT', 'MARA-ALOUD', MARA)
  const WHISPERED = row(52, 'ASSISTANT', 'MARA-WHISPERS', MARA, { targetParticipantIds: [OLIN, PELL] })
  const roomy = { contextCompressionSettings: null, connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'gpt-4o', maxContext: 60000, parameters: { max_tokens: 1000 } } }

  it('are marked in the history, and never in the voice the model answers in', async () => {
    const { formattedMessages } = await build([...ROWS, ALOUD, WHISPERED, row(53, 'USER', 'LAST', PELL)], {}, roomy)
    const holding = (text: string) => formattedMessages.find(m => m.content.includes(text))!
    expect(holding('MARA-ALOUD').role).toBe('assistant')
    expect(holding('MARA-WHISPERS')).toMatchObject({ role: 'user' })
    expect(holding('MARA-WHISPERS').content).toContain('(you whispered this privately to Olin and Pell; no one else present heard it) MARA-WHISPERS')
    for (const m of formattedMessages) if (m.role === 'assistant') expect(m.content).not.toContain('whispered this privately')
  })

  it('are read the same when a stored compression is looked up, one of only tool markup included', async () => {
    const rows = [...ROWS, ALOUD, WHISPERED, { ...WHISPERED, id: id(54), createdAt: at(54), content: '[[WHISPER to="Olin"]]psst[[/WHISPER]]' }]
    const { seatConversation } = await build(rows)
    expect(await lookedUpBy(rows)).toEqual({ messages: seatConversation.messages, scope: seatConversation.scope })
  })
})
