/**
 * What a Courier delta hands over besides the new rows, read off the rendered
 * bundle itself: the operator's inform passage (#870), and nothing from before
 * the seat's history begins, a running summary of it included (#958).
 */

import { INFORM_BLOCK_HEADER } from '@/lib/chat/context/inform-block'
import { MessageEventSchema } from '@/lib/schemas/types'
import { buildSummaryContent, buildSummaryOpaqueContent } from '@/lib/services/librarian-notifications/writer'
import { dispatchCourierTransport } from '@/lib/services/chat-message/courier-transport.service'

// Nobody here wears a disguise; the container this suite hands in is not the one the ledger is read from.
jest.mock('@/lib/disguises/ledger-loader', () => ({
  loadDisguiseLedger: async () => jest.requireActual<typeof import('@/lib/disguises/ledger')>('@/lib/disguises/ledger').EMPTY_DISGUISE_LEDGER,
}))

const at = (second: number) => `2026-05-01T00:00:${String(second).padStart(2, '0')}.000Z`
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const [WREN, HOLLIS] = [id(80), id(81)]
const PASSAGE = `${INFORM_BLOCK_HEADER}\n\nYou notice the clock has stopped.`
const FULL = [{ role: 'system', content: 'You are Wren.' }, { role: 'user', content: PASSAGE }]

const row = (n: number, content: string, more: object = {}) => ({
  id: id(n), type: 'message', role: 'USER', participantId: HOLLIS, content, createdAt: at(n), attachments: [], ...more,
})
const inform = row(12, 'You notice the clock has stopped.', { role: 'ASSISTANT', participantId: null, systemSender: 'host', systemKind: 'inform' })
const summary = (n: number) => row(n, buildSummaryContent('PRECIS'), {
  role: 'ASSISTANT', participantId: null, systemSender: 'librarian', systemKind: 'summary',
  opaqueContent: buildSummaryOpaqueContent('PRECIS'), summaryAnchor: { compactionGeneration: 1 },
})

/** Dispatch a turn for Wren, who last answered at second 10; the parked row. */
async function park(rows: object[], options: {
  delivery?: object
  wren?: object
  anchors?: string[]
  multi?: boolean
} = {}) {
  const addMessage = jest.fn(async (_chatId: string, _row: unknown) => undefined)
  await dispatchCourierTransport({
    repos: { chats: { addMessage, update: jest.fn(), readEveryEvent: async () => ({ rows, skipped: [] }) } } as never,
    chatId: 'chat-1',
    chat: {
      id: 'chat-1',
      participants: [
        { id: WREN, characterId: 'char-1', hasHistoryAccess: true, createdAt: at(0), ...options.wren },
        { id: HOLLIS, characterId: null, hasHistoryAccess: true, createdAt: at(0) },
      ],
      summaryAnchorMessageIds: options.anchors ?? [],
      courierCheckpoints: { 'char-1': { lastResolvedMessageId: id(9), resolvedAt: at(10) } },
    } as never,
    character: { id: 'char-1', name: 'Wren' } as never,
    characterParticipant: { id: WREN },
    userParticipantId: HOLLIS,
    isMultiCharacter: options.multi ?? false,
    participantCharacters: new Map(),
    resolvedIdentity: { name: 'Hollis', description: '', characterId: null },
    formattedMessages: FULL,
    delivery: { informContent: null, informRowIds: [], mailAlertsOwed: null, ...options.delivery },
    streaming: { effectiveProfile: { provider: 'CUSTOM', modelName: 'm', courierDeltaMode: true } } as never,
    controller: { enqueue: jest.fn() } as never,
    encoder: new TextEncoder(),
  })
  return addMessage.mock.calls[0][1] as {
    pendingExternalPrompt: string
    pendingExternalPromptFull: string
    pendingExternalDelivery: unknown
  }
}

const times = (text: string, part: string) => text.split(part).length - 1

describe('informs and letters (#870)', () => {
  it('puts the passage in the delta, once, after the new rows, and never the record', async () => {
    const parked = await park([row(11, 'Is it late?'), inform], { delivery: { informContent: PASSAGE, informRowIds: [id(40)] } })
    const delta = parked.pendingExternalPrompt
    expect(times(delta, 'the clock has stopped')).toBe(1)
    expect(delta).toContain(PASSAGE)
    expect(delta).not.toContain('Staff: The Host')
    expect(delta.indexOf('Is it late?')).toBeLessThan(delta.indexOf(PASSAGE))
    expect(delta.indexOf(PASSAGE)).toBeLessThan(delta.indexOf('# Your turn'))
    expect(times(parked.pendingExternalPromptFull, 'the clock has stopped')).toBe(1)
  })

  it('does not call it nothing new when the passage is all there is', async () => {
    const delta = (await park([inform], { delivery: { informContent: PASSAGE } })).pendingExternalPrompt
    expect(delta).toContain(PASSAGE)
    expect(delta).not.toContain('Nothing new')
    expect((await park([inform])).pendingExternalPrompt).toContain('Nothing new')
  })

  it('parks what is owed on the placeholder, in a shape the row keeps', async () => {
    const owed = { informRowIds: [id(40)], mailAlertsOwed: { vaultId: id(41), paths: ['Mail/1-from-ottoline.md'] } }
    const parked = await park([row(11, 'Is it late?')], { delivery: { informContent: PASSAGE, ...owed } })
    expect(parked.pendingExternalDelivery).toEqual(owed)
    expect(MessageEventSchema.parse(parked).pendingExternalDelivery).toEqual(owed)
  })

  it('owes nothing for a standing inform already delivered, or an empty postbag', async () => {
    const parked = await park([row(11, 'Is it late?')], {
      delivery: { informContent: PASSAGE, mailAlertsOwed: { vaultId: id(41), paths: [] } },
    })
    expect(parked.pendingExternalPrompt).toContain(PASSAGE)
    expect(parked.pendingExternalDelivery).toBeNull()
  })
})

describe('where the chat begins for the seat (#958)', () => {
  const newcomer = { hasHistoryAccess: false, createdAt: at(5) }
  const rows = [row(1, 'EARLY'), row(6, 'HEARD'), summary(12), row(13, 'LATE')]

  it('withholds a summary that reaches back past it, and keeps the rest', async () => {
    const delta = (await park(rows, { multi: true, wren: newcomer, anchors: [id(1), id(6)] })).pendingExternalPrompt
    expect(delta).not.toContain('PRECIS')
    expect(delta).toContain('LATE')
  })

  it('hands it to a seat with the history, and to one whose every folded turn it heard', async () => {
    expect((await park(rows, { multi: true, anchors: [id(1), id(6)] })).pendingExternalPrompt).toContain('PRECIS')
    expect((await park(rows, { multi: true, wren: newcomer, anchors: [id(6)] })).pendingExternalPrompt).toContain('PRECIS')
  })

  it('gives a seat that left and came back nothing said while it was away', async () => {
    const moved = (n: number, toStatus: string) => row(n, `Wren: ${toStatus}`, {
      role: 'ASSISTANT', participantId: null, systemSender: 'host', systemKind: 'status-change', hostEvent: { participantId: WREN, toStatus },
    })
    const delta = (await park(
      [moved(11, 'removed'), row(12, 'SECRET'), row(13, 'FACT', { isEstablishedFact: true }), moved(14, 'active'), row(15, 'BACK')],
      { multi: true, wren: { hasHistoryAccess: false } },
    )).pendingExternalPrompt
    expect(delta).not.toContain('SECRET')
    expect(delta).toContain('FACT')
    expect(delta).toContain('BACK')
  })
})

it('marks a whisper as private, whichever way it went, and leaves what was said aloud', async () => {
  const delta = (await park([
    row(11, 'TO-WREN', { targetParticipantIds: [WREN] }),
    row(12, 'FROM-WREN', { role: 'ASSISTANT', participantId: WREN, targetParticipantIds: [HOLLIS] }),
    row(13, 'ALOUD', { role: 'ASSISTANT', participantId: WREN }),
  ], { multi: true })).pendingExternalPrompt
  expect(delta).toContain('(whispered privately to you; no one else present heard this) TO-WREN')
  expect(delta).toMatch(/\(you whispered this privately to [^;]+; no one else present heard it\) FROM-WREN/)
  expect(delta).not.toMatch(/\) ALOUD/)
})
