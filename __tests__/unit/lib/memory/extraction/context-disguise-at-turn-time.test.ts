/**
 * The extraction context names a turn's speakers by the face each seat wore
 * when the turn was spoken, not the face it wears when the job runs (the
 * disguise ledger's rule 1).
 *
 * Extraction runs after the turn, in a job, and a regenerate or a catch-up
 * reads turns long past. Read by the ledger as it stands now, a turn spoken
 * under a disguise that has since come off was told to a holder who is not in
 * on it under the wearer's real name: a stored "Amy said …" for words that
 * holder heard from "Count Orlov". The reverse relabelled lines from before a
 * put-on with the disguise's name.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import { readExtractionSettings } from '@/lib/memory/settings'
import { buildExtractionContext } from '@/lib/memory/extraction'
import { summaryReaders } from '@/lib/chat/context/seat-reach'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import type { TurnTranscript } from '@/lib/services/chat-message/turn-transcript'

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
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

jest.mock('@/lib/memory/settings', () => ({
  readExtractionSettings: jest.fn(),
}))

jest.mock('@/lib/memory/time/calendar-refresh', () => ({
  refreshMemoryTimeZone: jest.fn(async () => 'UTC'),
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

const CHAT_ID = '11111111-1111-4111-8111-111111111111'
const PROFILE = { id: 'prof-1', userId: 'u1', provider: 'OPENAI', modelName: 'gpt-test', maxTokens: 8000 }

const CHARACTERS: Record<string, Record<string, unknown>> = {
  'char-amy': { id: 'char-amy', name: 'Amy', pronouns: null, aliases: [] },
  'char-ben': { id: 'char-ben', name: 'Ben', pronouns: null, aliases: [] },
  'char-cleo': { id: 'char-cleo', name: 'Cleo', pronouns: null, aliases: [] },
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

const CHAT = {
  id: CHAT_ID,
  chatType: 'salon',
  projectId: null,
  participants: [seat('p-amy', 'char-amy'), seat('p-ben', 'char-ben'), seat('p-cleo', 'char-cleo')],
}

const ORLOV: DisguiseSnapshot = {
  disguiseId: '22222222-2222-4222-8222-222222222222',
  name: 'Count Orlov',
  aliases: [],
  pronouns: null,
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
  takenAt: '2026-12-02T09:00:00.000Z',
}

function ledgerRow(
  over: Partial<ChatDisguiseTimelineRow> & Pick<ChatDisguiseTimelineRow, 'id' | 'kind' | 'entryIndex' | 'effectiveAt'>,
): ChatDisguiseTimelineRow {
  return {
    chatId: CHAT_ID,
    participantId: 'p-amy',
    characterId: 'char-amy',
    disguiseId: over.snapshot?.disguiseId ?? null,
    disguiseName: over.snapshot?.name ?? null,
    snapshot: null,
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: over.effectiveAt,
    ...over,
  }
}

/** Amy wore Count Orlov from 09:00 to 11:00; Cleo was in on it, Ben was not. */
const WORN_THEN_OFF: ChatDisguiseTimelineRow[] = [
  ledgerRow({
    id: '33333333-3333-4333-8333-333333333331',
    kind: 'on',
    entryIndex: 0,
    effectiveAt: '2026-12-02T09:00:00.000Z',
    snapshot: ORLOV,
    knownTo: ['p-cleo'],
  }),
  ledgerRow({
    id: '33333333-3333-4333-8333-333333333332',
    kind: 'off',
    entryIndex: 1,
    effectiveAt: '2026-12-02T11:00:00.000Z',
  }),
]

const WHILE_WORN = '2026-12-02T10:00:00.000Z'
const BEFORE_IT_WENT_ON = '2026-12-02T08:00:00.000Z'
const AFTER_IT_CAME_OFF = '2026-12-02T12:00:00.000Z'

function transcriptAt(turnTimestamp: string | null): TurnTranscript {
  return {
    turnOpenerMessageId: null,
    userMessage: null,
    characterSlices: [
      {
        characterId: 'char-amy',
        characterName: 'Amy',
        text: 'I have the key.',
        contributingMessageIds: ['m-amy'],
        lastMessageCreatedAt: turnTimestamp,
      },
      {
        characterId: 'char-ben',
        characterName: 'Ben',
        text: 'I will keep watch.',
        contributingMessageIds: ['m-ben'],
        lastMessageCreatedAt: turnTimestamp,
      },
    ],
    latestAssistantMessageId: 'm-ben',
    turnTimestamp,
  }
}

function prime(rows: ChatDisguiseTimelineRow[]) {
  jest.mocked(getInstanceSettings).mockResolvedValue({ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST' } } as never)
  jest.mocked(getRepositories).mockReturnValue({
    chats: { findById: jest.fn(async () => CHAT), getMessages: jest.fn(async () => []) },
    connections: {
      findById: jest.fn(async () => PROFILE),
      findAll: jest.fn(async () => [PROFILE]),
    },
    characters: {
      findById: jest.fn(async (id: string) => CHARACTERS[id] ?? null),
      findByIdRaw: jest.fn(async (id: string) => CHARACTERS[id] ?? null),
    },
    projects: { findById: jest.fn(async () => null) },
    disguiseTimeline: { findByChatId: jest.fn(async () => rows) },
  } as never)
}

function nameOf(transcript: TurnTranscript, characterId: string): string | undefined {
  return transcript.characterSlices.find(s => s.characterId === characterId)?.characterName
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
})

describe('a turn spoken under a disguise that has since come off', () => {
  it('is told to a holder who was not in on it under the disguise name', async () => {
    prime(WORN_THEN_OFF)
    const ctx = await buildExtractionContext(CHAT_ID, 'u1', { summaryReaders, connectionProfileId: 'prof-1' })

    const heardByBen = await ctx.transcriptFor('char-ben', transcriptAt(WHILE_WORN))

    expect(nameOf(heardByBen, 'char-amy')).toBe('Count Orlov')
    // Ben's own slice keeps his own name.
    expect(nameOf(heardByBen, 'char-ben')).toBe('Ben')
  })

  it('is told to a holder who was in on it under both names', async () => {
    prime(WORN_THEN_OFF)
    const ctx = await buildExtractionContext(CHAT_ID, 'u1', { summaryReaders, connectionProfileId: 'prof-1' })

    const heardByCleo = await ctx.transcriptFor('char-cleo', transcriptAt(WHILE_WORN))

    expect(nameOf(heardByCleo, 'char-amy')).toBe('Count Orlov (Amy in disguise)')
  })

  it('leaves the wearer out of the cast of a holder who could not place them then', async () => {
    prime(WORN_THEN_OFF)
    const ctx = await buildExtractionContext(CHAT_ID, 'u1', { summaryReaders, connectionProfileId: 'prof-1' })

    const bensCastThen = await ctx.castFor('char-ben', WHILE_WORN)
    const cleosCastThen = await ctx.castFor('char-cleo', WHILE_WORN)

    // A memory about the disguise is stored by its name, never the wearer's id.
    expect(bensCastThen.has('char-amy')).toBe(false)
    expect(cleosCastThen.get('char-amy')?.name).toBe('Count Orlov (Amy in disguise)')
  })
})

describe('a turn spoken with no disguise on', () => {
  it('keeps the real name for a turn from after the disguise came off', async () => {
    prime(WORN_THEN_OFF)
    const ctx = await buildExtractionContext(CHAT_ID, 'u1', { summaryReaders, connectionProfileId: 'prof-1' })

    const heardByBen = await ctx.transcriptFor('char-ben', transcriptAt(AFTER_IT_CAME_OFF))

    expect(nameOf(heardByBen, 'char-amy')).toBe('Amy')
    expect((await ctx.castFor('char-ben', AFTER_IT_CAME_OFF)).get('char-amy')?.name).toBe('Amy')
  })

  it('keeps the real name for a turn from before a disguise that is on now', async () => {
    // Still worn: only the `on` row.
    prime([WORN_THEN_OFF[0]])
    const ctx = await buildExtractionContext(CHAT_ID, 'u1', { summaryReaders, connectionProfileId: 'prof-1' })

    const before = await ctx.transcriptFor('char-ben', transcriptAt(BEFORE_IT_WENT_ON))
    const now = await ctx.transcriptFor('char-ben', transcriptAt(null))

    expect(nameOf(before, 'char-amy')).toBe('Amy')
    // A transcript with no timestamp reads as now.
    expect(nameOf(now, 'char-amy')).toBe('Count Orlov')
  })

  it('answers the same view for every moment in a chat nobody has worn a disguise in', async () => {
    prime([])
    const ctx = await buildExtractionContext(CHAT_ID, 'u1', { summaryReaders, connectionProfileId: 'prof-1' })

    const then = await ctx.castFor('char-ben', BEFORE_IT_WENT_ON)
    const later = await ctx.castFor('char-ben', AFTER_IT_CAME_OFF)

    expect(later).toBe(then)
    expect(then.get('char-amy')?.name).toBe('Amy')
  })
})

describe('a whisper in the turn', () => {
  const SECRET = 'The key is under the mat.'
  function whisperedTurn(): TurnTranscript {
    return {
      turnOpenerMessageId: null,
      userMessage: null,
      characterSlices: [
        {
          characterId: 'char-amy',
          characterName: 'Amy',
          text: `Good evening.\n\n${SECRET}`,
          contributingMessageIds: ['m-amy-1', 'm-amy-2'],
          lastMessageCreatedAt: AFTER_IT_CAME_OFF,
          parts: [
            { messageId: 'm-amy-1', text: 'Good evening.', participantId: 'p-amy', targetParticipantIds: null, createdAt: AFTER_IT_CAME_OFF },
            { messageId: 'm-amy-2', text: SECRET, participantId: 'p-amy', targetParticipantIds: ['p-ben'], createdAt: AFTER_IT_CAME_OFF },
          ],
        },
      ],
      latestAssistantMessageId: 'm-amy-2',
      turnTimestamp: AFTER_IT_CAME_OFF,
    }
  }

  it('is left out of the transcript of a holder who neither sent nor received it', async () => {
    prime([])
    const ctx = await buildExtractionContext(CHAT_ID, 'u1', { summaryReaders, connectionProfileId: 'prof-1' })

    const heardByCleo = await ctx.transcriptFor('char-cleo', whisperedTurn())
    const heardByBen = await ctx.transcriptFor('char-ben', whisperedTurn())
    const heardByAmy = await ctx.transcriptFor('char-amy', whisperedTurn())

    expect(heardByCleo.characterSlices[0].text).toBe('Good evening.')
    expect(heardByBen.characterSlices[0].text).toContain(SECRET)
    expect(heardByAmy.characterSlices[0].text).toContain(SECRET)
  })
})
