/**
 * Who a private Staff row goes to. With a seat, to that seat; with none (an
 * operator who plays nobody asks `@Name?`), to the operator alone. It is never
 * stored without targets, because such a row is everybody's.
 */

import { postCarinaResponse } from '@/lib/services/carina/writer'
import { postProsperoCarinaError, postProsperoCustomToolError } from '@/lib/services/prospero-notifications/writer'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { filterWhisperMessages } from '@/lib/chat/context/message-attribution'
import { isMessageVisibleToOperator } from '@/lib/ui/salon/whisper-visibility'
import type { MessageEvent } from '@/lib/schemas/types'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'

const ASKER = 'seat-asker'

/** Each writer of a private row, posting for a seat or for none. */
const WRITERS: Array<[string, (whisper: boolean, seat: string | null) => Promise<MessageEvent | null>]> = [
  ['a Carina answer', (whisper, askerParticipantId) => postCarinaResponse({
    chatId: 'chat-1', answer: 'In 1648.', answererId: 'char-archivist', question: 'When?', participantId: null, whisper, askerParticipantId,
  })],
  ['a Carina error', (whisper, askerParticipantId) => postProsperoCarinaError({
    chatId: 'chat-1', kind: 'not-found', characterName: 'Archivist', whisper, askerParticipantId,
  })],
  ['a custom tool error', (whisper, callerParticipantId) => postProsperoCustomToolError({
    chatId: 'chat-1', toolName: 'unlock', reason: 'no such tool', whisper, callerParticipantId,
  })],
]

let repos: FakeRepositories
const stored = () => repos.mocks.chats.addMessage.mock.calls[0][1] as MessageEvent

beforeEach(() => {
  repos = useFakeRepositories({
    chats: {
      findById: (async () => ({ id: 'chat-1', participants: [] })) as never,
      addMessage: (async () => undefined) as never,
    },
  })
})

describe.each(WRITERS)('%s', (_name, post) => {
  it('goes to the operator alone when it is private and nobody asked from a seat', async () => {
    const posted = await post(true, null)
    expect(stored().targetParticipantIds).toEqual([SINGLE_USER_ID])
    expect(posted?.targetParticipantIds).toEqual([SINGLE_USER_ID])
    expect(filterWhisperMessages([stored()], 'seat-other')).toEqual([])
    expect(isMessageVisibleToOperator(stored(), { showAllWhispers: false, userParticipantIds: new Set() })).toBe(true)
  })

  it('goes to the asking seat when there is one', async () => {
    await post(true, ASKER)
    expect(stored().targetParticipantIds).toEqual([ASKER])
  })

  it.each([[null], [ASKER]])('is public when it is not private (seat %s)', async (seat) => {
    await post(false, seat)
    expect(stored().targetParticipantIds).toBeNull()
  })
})
