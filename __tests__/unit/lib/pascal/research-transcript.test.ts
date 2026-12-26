/**
 * The conversation a researched consult reads: the scene as the seat that ran
 * the tool sees it.
 *
 * What matters most here is what is left OUT. The answer is posted into the
 * scene, so a whisper the caller was not party to must never reach the
 * researcher, and a run with no seat sees public messages only. The Staff's
 * context posts are left out too: they are not the scene, and they would fill
 * the window.
 */

import {
  buildResearchTranscript,
  OPAQUE_STAFF_SPEAKER,
  RESEARCH_TRANSCRIPT_CHARS,
  RESEARCH_TRANSCRIPT_MESSAGES,
  staffPostIsScene,
} from '@/lib/pascal/research-transcript'
import type { ChatEvent, MessageEvent } from '@/lib/schemas/types'

const RIYA = 'seat-riya'
const MARCUS = 'seat-marcus'
const OPERATOR = 'seat-operator'
const NAMES = new Map([
  [RIYA, 'Riya'],
  [MARCUS, 'Marcus'],
  [OPERATOR, 'Charlie'],
])

const CHAT = { id: 'chat-1', participants: [] }

let clock = 0
function message(over: Partial<MessageEvent> & { content: string }): MessageEvent {
  clock += 1
  return {
    type: 'message',
    id: `00000000-0000-4000-8000-${String(clock).padStart(12, '0')}`,
    role: 'ASSISTANT',
    attachments: [],
    createdAt: new Date(1_700_000_000_000 + clock * 1000).toISOString(),
    ...over,
  } as MessageEvent
}

const said = (participantId: string, content: string, over: Partial<MessageEvent> = {}) =>
  message({ participantId, content, role: participantId === OPERATOR ? 'USER' : 'ASSISTANT', ...over })

const view = (events: ChatEvent[], callerParticipantId: string | null, over: Partial<Parameters<typeof buildResearchTranscript>[0]> = {}) =>
  buildResearchTranscript({ chat: CHAT, events, callerParticipantId, opaqueAnywhere: false, speakerNames: NAMES, ...over })

beforeEach(() => {
  clock = 0
})

describe('which messages the researcher sees', () => {
  const events = [
    said(OPERATOR, 'The Archive terminal hums in the corner.'),
    said(RIYA, 'I want to know who signed the charter.'),
    said(MARCUS, 'Do not let her see the ledger.', { targetParticipantIds: [OPERATOR] }),
    said(MARCUS, 'Riya, the seal is false.', { targetParticipantIds: [RIYA] }),
    said(RIYA, 'Understood. Keep it quiet.', { targetParticipantIds: [MARCUS] }),
  ]

  it('keeps the caller seat\'s own whispers and drops the ones it was not party to', () => {
    const result = view(events, RIYA)
    expect(result.seatFiltered).toBe(true)
    expect(result.text).toContain('who signed the charter')
    expect(result.text).toContain('the seal is false')
    expect(result.text).toContain('Keep it quiet')
    expect(result.text).not.toContain('Do not let her see the ledger')
  })

  it('shows a different seat a different conversation', () => {
    const result = view(events, MARCUS)
    expect(result.text).toContain('Do not let her see the ledger')
    expect(result.text).toContain('the seal is false')
  })

  it('shows a seat without the chat history only what was said since it joined (#1024)', () => {
    const rows = [
      said(OPERATOR, 'The silver goes on Friday.'),
      said(OPERATOR, 'The bridge is down.', { isEstablishedFact: true }),
      said(RIYA, 'Marcus, do come in.'),
    ]
    const chat = (hasHistoryAccess: boolean) => ({
      id: 'chat-1',
      participants: [
        { id: RIYA, characterId: 'char-riya', hasHistoryAccess: false, createdAt: new Date(1_700_000_000_000).toISOString() },
        { id: MARCUS, characterId: 'char-marcus', hasHistoryAccess, createdAt: rows[2].createdAt },
      ],
    }) as never
    const late = view(rows, MARCUS, { chat: chat(false) })
    expect(late.text).not.toContain('silver')
    expect(late.text).toContain('The bridge is down.')
    expect(late.text).toContain('do come in')
    expect(view(rows, MARCUS, { chat: chat(true) }).text).toContain('silver')
    expect(view(rows, RIYA, { chat: chat(false) }).text).toContain('silver')
  })

  it('shows a run with no seat the public messages only', () => {
    const result = view(events, null)
    expect(result.seatFiltered).toBe(false)
    expect(result.messagesKept).toBe(2)
    expect(result.text).toContain('The Archive terminal hums')
    expect(result.text).toContain('who signed the charter')
    expect(result.text).not.toContain('ledger')
    expect(result.text).not.toContain('the seal is false')
    expect(result.text).not.toContain('Keep it quiet')
  })

  it('marks a private line as whispered, so the researcher knows it was not said to the room', () => {
    const result = view(events, RIYA)
    expect(result.text).toContain('Marcus (whispered): Riya, the seal is false.')
    expect(result.text).toContain('Riya (whispered): Understood. Keep it quiet.')
    expect(result.text).toContain('Riya: I want to know who signed the charter.')
  })
})

describe('what is left out', () => {
  it('drops TOOL and SYSTEM rows, and non-message events', () => {
    const events: ChatEvent[] = [
      message({ role: 'SYSTEM', content: 'You are Riya, an archivist.' }),
      said(RIYA, 'Let me ask the terminal.'),
      message({ role: 'TOOL', content: '{"tool":"run_custom","result":"secret tool payload"}' }),
      { type: 'context-summary', id: '00000000-0000-4000-8000-999999999999', context: 'A folded summary.', createdAt: new Date().toISOString() } as unknown as ChatEvent,
    ]
    const result = view(events, RIYA)
    expect(result.messagesKept).toBe(1)
    expect(result.text).toBe('Riya: Let me ask the terminal.')
  })

  it('never reads reasoning: it is a separate field, and only content is rendered', () => {
    const result = view([said(RIYA, 'I will ask.', { reasoningContent: 'PRIVATE CHAIN OF THOUGHT' })], RIYA)
    expect(result.text).not.toContain('PRIVATE CHAIN OF THOUGHT')
  })

  it('drops the record-only inform row', () => {
    const result = view(
      [
        message({ systemSender: 'host', systemKind: 'inform', content: 'Riya was told out of character that the vault is empty.' }),
        said(RIYA, 'Hello.'),
      ],
      RIYA
    )
    expect(result.text).toBe('Riya: Hello.')
  })
})

describe('Staff posts that are the scene stay in', () => {
  const pascal = message({
    systemSender: 'pascal',
    systemKind: 'custom-tool-result',
    content: '🎲 **The Meridian Archive**\n\nThree signatures, one of them forged.',
    opaqueContent: '🎲 **The Meridian Archive**\n\nThree signatures, one of them forged.',
  })

  it('keeps an instrument\'s earlier answer: it is part of the scene', () => {
    const result = view([pascal, said(RIYA, 'Which one was forged?')], RIYA)
    expect(result.messagesKept).toBe(2)
    expect(result.text).toContain('Three signatures, one of them forged.')
  })

  it('names the Staff member in a transparent chat', () => {
    expect(view([pascal], RIYA).text.startsWith('Pascal')).toBe(true)
  })

  it('reads the persona-free body and names no Staff member in a chat that is opaque anywhere', () => {
    const host = message({
      systemSender: 'host',
      systemKind: 'scenario',
      content: 'The Host clears his throat: the scene is a rain-lashed archive.',
      opaqueContent: 'The scene is a rain-lashed archive.',
    })
    const transparent = view([host], RIYA)
    expect(transparent.text).toContain('The Host clears his throat')

    const opaque = view([host], RIYA, { opaqueAnywhere: true })
    expect(opaque.text).toBe(`${OPAQUE_STAFF_SPEAKER}: The scene is a rain-lashed archive.`)
    expect(opaque.text).not.toContain('Host')
  })

  it('falls back to the content when a Staff row has no persona-free body', () => {
    const legacy = message({ systemSender: 'host', systemKind: 'scenario', content: 'Rain on the archive roof.' })
    expect(view([legacy], RIYA, { opaqueAnywhere: true }).text).toBe(`${OPAQUE_STAFF_SPEAKER}: Rain on the archive roof.`)
  })

  it('names a line announced as a character by that character', () => {
    const announced = message({
      systemSender: 'pascal',
      systemKind: 'custom-tool-result',
      content: 'The lock gives.',
      customAnnouncer: { kind: 'character', characterId: 'char-marcus' },
    })
    const result = view([announced], RIYA, { characterNamesById: new Map([['char-marcus', 'Marcus']]) })
    expect(result.text).toBe('Marcus: The lock gives.')
  })

  it('leaves a Staff whisper to another seat out', () => {
    const recall = message({
      systemSender: 'commonplaceBook',
      systemKind: 'memory-recap',
      content: 'Marcus remembers the forged seal.',
      targetParticipantIds: [MARCUS],
    })
    expect(view([recall, said(RIYA, 'Hello.')], RIYA).text).toBe('Riya: Hello.')
  })
})

describe('Staff context is not the scene', () => {
  // Everything here is something the seat's own model is handed, so the seat
  // "can see" it. None of it is conversation.
  const context = [
    message({ systemSender: 'concierge', systemKind: 'danger', content: 'Operator advisory: this conversation is Moderated.' }),
    message({ systemSender: 'prospero', systemKind: 'project-and-general-context', content: 'Project context: three stores are linked.' }),
    message({ systemSender: 'prospero', systemKind: 'general-context', content: 'Every character has the shared shelf.' }),
    message({ systemSender: 'prospero', systemKind: 'group-context', content: 'Your own character vault: twelve files.', targetParticipantIds: [RIYA] }),
    message({ systemSender: 'prospero', systemKind: 'tool-run', content: 'A tool was run.' }),
    message({ systemSender: 'host', systemKind: 'user-character', content: 'Charlie is the user\'s voice here.' }),
    message({ systemSender: 'host', systemKind: 'add', content: 'Riya has joined the scene. Identity: an archivist.' }),
    message({ systemSender: 'host', systemKind: 'turn-pass', content: 'The floor passes to Marcus.' }),
    message({ systemSender: 'host', systemKind: 'autonomous-room-halfway', content: 'We have reached the midpoint.' }),
    message({ systemSender: 'aurora', systemKind: 'opening-outfit', content: 'Riya\'s current attire: a grey coat.' }),
    message({ systemSender: 'commonplaceBook', systemKind: 'consolidated', content: 'Riya remembers the forged seal.', targetParticipantIds: [RIYA] }),
    message({ systemSender: 'librarian', systemKind: 'summary', content: 'So far: the charter was questioned.', targetParticipantIds: [RIYA] }),
    message({ systemSender: 'librarian', systemKind: 'opened-by-user', content: 'The operator opened ledger.md.' }),
    message({ systemSender: 'suparna', systemKind: 'mail-delivery', content: 'A letter has arrived for Riya.', targetParticipantIds: [RIYA] }),
    message({ systemSender: 'ariel', systemKind: 'session-opened', content: 'A terminal was opened.' }),
  ]

  it('leaves out what a seat is told for its own turn, though the seat can see it', () => {
    const result = view([...context, said(RIYA, 'Who signed the charter?')], RIYA)
    expect(result.text).toBe('Riya: Who signed the charter?')
    expect(result.staffLeftOut).toBe(context.length)
    expect(result.messagesVisible).toBe(1)
  })

  it('does not let Staff context use up the window', () => {
    // A long run of context posts on either side of two lines of dialogue.
    const flood = (label: string) =>
      Array.from({ length: RESEARCH_TRANSCRIPT_MESSAGES }, (_unused, i) =>
        message({ systemSender: 'prospero', systemKind: 'general-context', content: `${label} ${i} ${'x'.repeat(900)}` })
      )
    const result = view(
      [said(OPERATOR, 'Ask the Archive who signed it.'), ...flood('before'), said(RIYA, 'I will ask.'), ...flood('after')],
      RIYA
    )
    expect(result.messagesKept).toBe(2)
    expect(result.text).toBe('Charlie: Ask the Archive who signed it.\n\nRiya: I will ask.')
  })

  it('leaves out a Staff kind nobody has named as scene', () => {
    const novel = message({ systemSender: 'host', systemKind: 'a-kind-added-next-year', content: 'Something new.' })
    expect(view([novel, said(RIYA, 'Hello.')], RIYA).text).toBe('Riya: Hello.')
  })

  it('keeps the scenario, its revision, a settled fact, Pascal, Carina and an operator\'s announcement', () => {
    const scene = [
      message({ systemSender: 'host', systemKind: 'scenario', content: 'Scene: a rain-lashed archive.' }),
      message({ systemSender: 'host', systemKind: 'scenario-change', content: 'The scene moves to the roof.' }),
      message({ systemSender: 'host', systemKind: 'established-fact', content: 'The archive burned in 1887.' }),
      message({ systemSender: 'pascal', systemKind: 'custom-tool-result', content: 'Three signatures, one forged.' }),
      message({ systemSender: 'pascal', systemKind: 'inventory-change', content: 'Riya takes up the brass key.' }),
      message({ systemSender: 'carina', systemKind: 'carina-response', content: 'The charter is dated 1871.' }),
      message({ systemSender: 'lantern', systemKind: 'announcement', content: 'Thunder rolls over the town.' }),
    ]
    const result = view(scene, RIYA)
    expect(result.messagesKept).toBe(scene.length)
    expect(result.staffLeftOut).toBe(0)
    for (const row of scene) expect(result.text).toContain(row.content)
  })

  it('keeps a line announced under a character\'s or a made-up name: it has no Staff sender', () => {
    const asCharacter = message({
      systemKind: 'announcement',
      content: 'I am at the door.',
      customAnnouncer: { kind: 'character', characterId: 'char-marcus' },
    })
    const asCustom = message({
      systemKind: 'announcement',
      content: 'Last orders.',
      customAnnouncer: { kind: 'custom', displayName: 'The Barman' },
    })
    const result = view([asCharacter, asCustom], RIYA, { characterNamesById: new Map([['char-marcus', 'Marcus']]) })
    expect(result.text).toBe('Marcus: I am at the door.\n\nThe Barman: Last orders.')
  })

  it('still filters by seat first: a scene post whispered to someone else is not shown', () => {
    const privateRoll = message({
      systemSender: 'pascal',
      systemKind: 'custom-tool-result',
      content: 'For Marcus alone: the seal is false.',
      targetParticipantIds: [MARCUS],
    })
    expect(view([privateRoll, said(RIYA, 'Hello.')], RIYA).text).toBe('Riya: Hello.')
    expect(view([privateRoll], MARCUS).text).toContain('the seal is false')
  })
})

describe('staffPostIsScene', () => {
  it('is not a question about a row with no Staff sender', () => {
    expect(staffPostIsScene({ systemSender: null, systemKind: null })).toBe(false)
    expect(staffPostIsScene({ systemKind: 'announcement' })).toBe(false)
  })

  it.each([
    ['host', 'scenario', true],
    ['host', 'scenario-change', true],
    ['host', 'established-fact', true],
    ['pascal', 'custom-tool-result', true],
    ['pascal', 'inventory-change', true],
    ['carina', 'carina-response', true],
    ['lantern', 'announcement', true],
    ['host', 'announcement', true],
    ['host', 'add', false],
    ['host', 'user-character', false],
    ['host', 'nudge', false],
    ['host', 'continuation-from', false],
    ['prospero', 'general-context', false],
    ['prospero', 'group-context', false],
    ['prospero', 'custom-tool-error', false],
    ['commonplaceBook', 'consolidated', false],
    ['commonplaceBook', 'relevant-conversations', false],
    ['concierge', 'danger', false],
    ['aurora', 'outfit-change', false],
    ['librarian', 'summary', false],
    // A scenario kind is the Host's alone.
    ['prospero', 'scenario', false],
    ['host', null, false],
  ])('%s / %s → %s', (systemSender, systemKind, expected) => {
    expect(staffPostIsScene({ systemSender: systemSender as never, systemKind })).toBe(expected)
  })
})

describe('the window', () => {
  it('keeps the newest messages up to the message cap', () => {
    const events = Array.from({ length: RESEARCH_TRANSCRIPT_MESSAGES + 12 }, (_unused, i) => said(RIYA, `line ${i}`))
    const result = view(events, RIYA)
    expect(result.messagesVisible).toBe(RESEARCH_TRANSCRIPT_MESSAGES + 12)
    expect(result.messagesKept).toBe(RESEARCH_TRANSCRIPT_MESSAGES)
    expect(result.text).toContain(`line ${RESEARCH_TRANSCRIPT_MESSAGES + 11}`)
    expect(result.text).not.toContain('line 11\n')
    expect(result.text.startsWith('Riya: line 12')).toBe(true)
  })

  it('drops the oldest first until the character cap is met', () => {
    const big = 'x'.repeat(3000)
    const events = Array.from({ length: 10 }, (_unused, i) => said(RIYA, `${i}:${big}`))
    const result = view(events, RIYA)
    expect(result.text.length).toBeLessThanOrEqual(RESEARCH_TRANSCRIPT_CHARS)
    expect(result.messagesKept).toBeLessThan(10)
    // The newest survives; the oldest does not.
    expect(result.text).toContain('9:xxx')
    expect(result.text).not.toContain('0:xxx')
  })

  it('cuts one enormous message rather than letting it be the whole view unbounded', () => {
    const result = view([said(RIYA, 'y'.repeat(RESEARCH_TRANSCRIPT_CHARS * 3))], RIYA)
    expect(result.messagesKept).toBe(1)
    expect(result.text.length).toBeLessThan(RESEARCH_TRANSCRIPT_CHARS + 100)
  })

  it('honours smaller caps when given them', () => {
    const events = Array.from({ length: 8 }, (_unused, i) => said(RIYA, `line ${i}`))
    expect(view(events, RIYA, { maxMessages: 3 }).messagesKept).toBe(3)
    expect(view(events, RIYA, { maxChars: 40 }).text.length).toBeLessThanOrEqual(40)
  })

  it('is empty, not an error, for a chat with nothing to show', () => {
    expect(view([], RIYA)).toEqual({ text: '', messagesKept: 0, messagesVisible: 0, seatFiltered: true, staffLeftOut: 0 })
  })
})

describe('established facts', () => {
  it('keeps an established fact and labels it as one', () => {
    const fact = message({ systemSender: 'host', systemKind: 'established-fact', content: 'The archive burned in 1887.' })
    const result = view([fact], null)
    expect(result.text).toContain('Established fact')
    expect(result.text).toContain('The archive burned in 1887.')
  })
})
