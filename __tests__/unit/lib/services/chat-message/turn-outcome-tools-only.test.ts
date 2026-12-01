/**
 * A tools-only turn spends the speaker's place in the cycle (#393).
 *
 * The turn's tool rows are not ASSISTANT messages, so the write-time cycle
 * advance never counts them. Without the settle step recording the turn, a
 * character who hit the tool-iteration cap without a word stayed "unspoken"
 * and the chain picked them again — re-running (and re-billing) their tools.
 */

import { settleTurn, type SettleTurnParams } from '@/lib/services/chat-message/turn-outcome.service'

jest.mock('@/lib/logging/create-logger', () => {
  const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() })
  return { createServiceLogger: jest.fn(logger), createLogger: jest.fn(logger) }
})
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  saveToolMessages: jest.fn(async () => ({ firstToolMessageId: 'tool-msg-1' })),
}))
jest.mock('@/lib/post-office/mailbox', () => ({ markMailAlertsDelivered: jest.fn(async () => undefined) }))
jest.mock('@/lib/wardrobe/outfit-change-effects', () => ({ flushPendingWardrobeAnnouncements: jest.fn(async () => undefined) }))
jest.mock('@/lib/inventory/equip-effects', () => ({ flushPendingInventoryAnnouncements: jest.fn(async () => undefined) }))
jest.mock('@/lib/chat/turn-control', () => ({ isCurrentTurnStopped: jest.fn(() => false) }))
jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostTurnPassAnnouncement: jest.fn(async () => null),
  postHostTurnYieldAnnouncement: jest.fn(async () => null),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  encodeTurnDoneEvent: jest.fn(() => new Uint8Array()),
  encodeHandAnsweredEvent: jest.fn(() => new Uint8Array()),
  encodeHostAnnouncementEvent: jest.fn(() => new Uint8Array()),
  safeEnqueue: jest.fn(() => true),
}))

const seat = (id: string) => ({
  id,
  type: 'CHARACTER',
  characterId: `char-${id}`,
  controlledBy: 'llm',
  isActive: true,
  status: 'active',
})

function paramsFor(chatRow: Record<string, unknown>) {
  const update = jest.fn(async () => undefined)
  const repos = {
    chats: {
      findById: jest.fn(async () => chatRow),
      update,
    },
  }
  const params = {
    repos,
    chatId: 'chat-1',
    userId: 'user-1',
    chat: { isPaused: false, allowCrossCharacterVaultReads: false },
    character: { id: 'char-A', name: 'Tobias', aliases: [] },
    characterParticipant: { id: 'A' },
    isMultiCharacter: true,
    userParticipantId: null,
    operatorName: 'You',
    offerYield: false,
    streaming: { fullResponse: '' },
    toolMessages: [{ toolName: 'generate_image' }],
    generatedImagePaths: [],
    toolContext: {},
    mailAlertsOwed: null,
    recovery: {},
    contentWasFlaggedDangerous: false,
    conciergePolicy: {},
    finalizeReply: jest.fn(),
    controller: {},
    encoder: new TextEncoder(),
  } as unknown as SettleTurnParams
  return { params, update }
}

describe('settleTurn — tools-only (#393)', () => {
  it('records the speaker as having spoken this cycle and strikes them from the rotation', async () => {
    const { params, update } = paramsFor({
      isPaused: false,
      participants: [seat('A'), seat('B')],
      spokenThisCycleParticipantIds: JSON.stringify([]),
      cycleOrderParticipantIds: JSON.stringify(['A', 'B']),
    })

    const result = await settleTurn(params)

    expect(result.hasContent).toBe(true)
    expect(result.messageId).toBe('tool-msg-1')
    expect(result.closedCycle).toBe(false)
    expect(update).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      spokenThisCycleParticipantIds: JSON.stringify(['A']),
      cycleOrderParticipantIds: JSON.stringify(['B']),
    }))
  })

  it('closes the cycle when the tools-only speaker was the last one owed a turn', async () => {
    const { params, update } = paramsFor({
      isPaused: false,
      participants: [seat('A'), seat('B')],
      spokenThisCycleParticipantIds: JSON.stringify(['B']),
      cycleOrderParticipantIds: JSON.stringify(['A']),
    })

    const result = await settleTurn(params)

    expect(result.closedCycle).toBe(true)
    expect(update).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      spokenThisCycleParticipantIds: JSON.stringify(['A']),
      cycleOrderParticipantIds: JSON.stringify([]),
    }))
  })
})
