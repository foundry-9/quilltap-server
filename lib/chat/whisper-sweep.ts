/**
 * Snapshot-whisper sweep.
 *
 * Several Staff whispers are snapshots, not records: the Commonplace Book's
 * per-turn whisper, Aurora's Core whisper, the fold-posted relevant-conversations
 * list. Once a fresher one lands for a recipient, the recipient's earlier ones
 * of the same kind are stale, and the writer removes them — *after* the fresh
 * one is durably posted, so a failed post can never leave the recipient with
 * none at all.
 *
 * The recipient is a whisper scope (`isInWhisperScope`): the participant the
 * whisper was addressed to, or `null` for an untargeted one. A sweep for a
 * participant takes the untargeted ones of the kind as well: they are left from
 * when the chat had one seat, and every seat reads them. The chat is read
 * fresh, after the post, so a whisper an overlapping build posted is swept
 * too and at most one stands per recipient. A sweep is
 * best-effort — a stale whisper left standing is untidy, a thrown turn is not —
 * so failures are logged and swallowed.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { isInWhisperScope } from '@/lib/schemas/chat.types'
import type { MessageEvent } from '@/lib/schemas/types'
import { SNAPSHOT_WHISPERS, type SnapshotWhisperKind } from '@/lib/chat/snapshot-whispers'

export interface SweepPriorWhispersParams {
  chatId: string
  /** The whisper just posted; never swept. */
  keepId: string
  /** The scope it was posted to — participant id, or null for untargeted. */
  targetParticipantId: string | null
  /** The kind of the one kept (`lib/chat/snapshot-whispers.ts`). */
  kind: SnapshotWhisperKind
  /** Log prefix of the writer doing the sweeping, e.g. `[CoreWhisper]`. */
  logTag: string
}

/**
 * Delete every whisper of the kept one's kind in its scope, and every
 * untargeted one, except the kept one. Returns how many were removed (0 on failure).
 */
export async function sweepPriorWhispers(params: SweepPriorWhispersParams): Promise<number> {
  const { chatId, keepId, targetParticipantId, kind, logTag } = params
  const isSameKind = SNAPSHOT_WHISPERS[kind]
  try {
    const repos = getRepositories()
    // Read after the post, not from a snapshot taken before it: a build for
    // the same recipient that overlapped this one posted after any snapshot
    // of ours, and only a fresh read sees its whisper to sweep it.
    const events = await repos.chats.getMessages(chatId)
    const stale = events
      .filter((m): m is MessageEvent => m.type === 'message')
      .filter(m => m.id !== keepId && isSameKind(m) && (isInWhisperScope(m, targetParticipantId) || isInWhisperScope(m, null)))
      .map(m => m.id)
    if (stale.length === 0) return 0

    const removed = await repos.chats.deleteMessagesByIds(chatId, stale)
    logger.info(`${logTag} Swept stale whispers`, {
      chatId,
      messageId: keepId,
      targetParticipantId,
      deletedCount: removed,
    })
    return removed
  } catch (error) {
    logger.warn(`${logTag} Failed to sweep stale whispers`, {
      chatId,
      targetParticipantId,
      error: getErrorMessage(error),
    })
    return 0
  }
}
