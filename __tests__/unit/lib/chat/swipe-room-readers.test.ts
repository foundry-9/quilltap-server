/**
 * The readers beside the prompt and the fold: what a title, the scene, a
 * picture, a consult and a rewrite are made from, and what paces them. Each
 * reads a regenerated reply as its newest version.
 */

import { calculateInterchangeCount } from '@/lib/chat/context-summary'
import { computeConversationStats } from '@/lib/file-storage/conversation-summary-vault-bridge'
import { extractRoomConversation, extractVisibleConversation } from '@/lib/memory/cheap-llm-tasks'
import { buildResearchTranscript } from '@/lib/pascal/research-transcript'
import { buildRecentConversationContext } from '@/lib/services/chat-message/answer-confirmation.service'

const row = (id: string, role: string, content: string, swipeIndex?: number) => ({
  type: 'message', id, role, content, participantId: role === 'USER' ? 'ada' : 'percival', attachments: [],
  createdAt: `2026-01-01T10:00:0${id}.000Z`,
  ...(swipeIndex === undefined ? {} : { swipeGroupId: 'group', swipeIndex }),
})
const ROWS = [
  row('1', 'USER', 'Where is the key?'),
  row('2', 'ASSISTANT', 'REJECTED: in the well', 0),
  row('3', 'ASSISTANT', 'KEPT: under the mat', 1),
  row('4', 'USER', 'So it is.'),
] as never[]
const NAMES = new Map([['ada', 'Ada'], ['percival', 'Percival']])

const READERS: Array<[string, () => string | null]> = [
  ['the compression of a turn', () => extractVisibleConversation(ROWS).map((m) => m.content).join('|')],
  ['the title (checked or by request), the scene and the pictures', () => extractRoomConversation(ROWS).map((m) => m.content).join('|')],
  ['a researched consult', () => buildResearchTranscript({ chat: { id: 'chat-1', participants: [] }, events: ROWS, callerParticipantId: null, opaqueAnywhere: false, speakerNames: NAMES }).text],
  ['the answer confirmation', () => buildRecentConversationContext(ROWS, NAMES)],
]

it.each(READERS)('%s: the newest version only', (_name, read) => {
  expect(read()).toContain('KEPT')
  expect(read()).not.toContain('REJECTED')
})

it('a regenerated reply is one turn of the pace, in a room and in a chat', () => {
  expect(calculateInterchangeCount(ROWS, 'autonomous')).toBe(1)
  const twice = [...ROWS.slice(0, 3), row('5', 'USER', 'And?'), row('6', 'USER', 'Well?')] as never[]
  expect(calculateInterchangeCount(twice)).toBe(1)
})

it('a regenerated reply is one message of the summary’s count', () => {
  expect(computeConversationStats(ROWS).messageCount).toBe(3)
})
