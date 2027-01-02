/**
 * Is an autonomous room busy? The one question for a change that no turn of the
 * room may straddle: a change of face, the rebuild of its summary, and merging
 * the room into another chat.
 *
 * The run state alone does not answer it. A turn runs in the job child, and all
 * it writes lands together when it ends. Pause, Stop and the operator taking a
 * seat change the chat's row at once and leave the turn to finish, so the room
 * can be paused, stopped or an ordinary chat with a turn still to land.
 *
 * It answers for the moment it is asked. A run started or resumed between the
 * answer and the change is not held back: S7.P26 (`changeRoom`) closes that,
 * once a room's turn registers in `turn-control.ts` as a stream does, and then
 * the question to the job queue goes.
 *
 * @module chat/room-busy
 */

import { withConnectionTurn } from '@/lib/database/connection-turn'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'

/** `running`: a run is under way. `finishing`: none is, but a turn of it is still being written. */
export type RoomBusy = 'running' | 'finishing' | null

/** What a person is told who would change a room in which a turn is still being written. */
export const ROOM_FINISHING_MESSAGE = 'The room is still finishing a turn. Try again in a moment.'

/**
 * What keeps the chat busy, or null. Throws when either read fails: "could not
 * read" is not "no turn".
 *
 * Both reads are made in a turn on the connection. A finished turn is marked
 * completed first and its writes are replayed after that, in one transaction on
 * the connection this reads from; without the turn, a question asked meanwhile
 * would find no turn at work and half of what it wrote. So read the chat after
 * this has answered, not before.
 */
export async function whatKeepsRoomBusy(chatId: string): Promise<RoomBusy> {
  return withConnectionTurn('main', 'is the room busy', () => withStrictRepositoryFailures(async () => {
    const repos = getRepositories()
    const chat = await repos.chats.findById(chatId)
    const jobs = await repos.backgroundJobs.findWorkingForChat(chatId, 'AUTONOMOUS_ROOM_TURN')
    const running = chat?.chatType === 'autonomous' && chat.runState === 'running'
    const busy: RoomBusy = running ? 'running' : jobs.length > 0 ? 'finishing' : null
    logger.debug('[RoomBusy] Asked whether the room is busy', {
      context: 'room-busy', chatId, busy, chatType: chat?.chatType ?? null, runState: chat?.runState ?? null, turnJobs: jobs,
    })
    return busy
  }))
}
