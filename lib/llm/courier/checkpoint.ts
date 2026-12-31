/**
 * The Courier's delta checkpoint: what the outside app has already been shown.
 *
 * One entry per character in `chats.courierCheckpoints`. It is written when a
 * pasted reply is saved, and it describes the bundle that reply answered: when
 * the bundle was made, and which other seats' turns were still waiting for
 * their paste then. The next delta takes the rows dated after the bundle, and
 * the replies those waiting turns have had since. Such a reply is saved into
 * the row that was parked, so it keeps a date from before the bundle and is
 * found by its id.
 *
 * Pure. This file is the only reader and the only maker of a checkpoint.
 *
 * @module llm/courier/checkpoint
 */

import type { MessageEvent } from '@/lib/schemas/types'

export interface CourierCheckpoint {
  /** The row the pasted reply was saved into. */
  lastResolvedMessageId: string
  /** ISO time the answered bundle was made: its placeholder's own `createdAt`. */
  renderedAt: string
  /** Rows of other seats that were waiting for a paste when it was made. */
  stillParked: string[]
}

/** A Courier turn that waits for its paste. Its row has no words yet. */
export function isParkedCourierRow(row: Pick<MessageEvent, 'pendingExternalPrompt'>): boolean {
  return Boolean(row.pendingExternalPrompt)
}

/**
 * Read one stored entry, or null when it holds no usable time (the next turn
 * then sends the full bundle). Versions before 5.1 stored
 * `{ lastResolvedMessageId, resolvedAt }`, the time of the paste. Such an entry
 * reads as it did then: every row after that time, and nothing parked.
 */
export function readCourierCheckpoint(stored: unknown): CourierCheckpoint | null {
  if (!stored || typeof stored !== 'object') return null
  const entry = stored as { lastResolvedMessageId?: unknown; renderedAt?: unknown; resolvedAt?: unknown; stillParked?: unknown }
  const renderedAt = entry.renderedAt ?? entry.resolvedAt
  if (typeof renderedAt !== 'string' || !renderedAt) return null
  return {
    lastResolvedMessageId: typeof entry.lastResolvedMessageId === 'string' ? entry.lastResolvedMessageId : '',
    renderedAt,
    stillParked: Array.isArray(entry.stillParked)
      ? entry.stillParked.filter((id): id is string => typeof id === 'string')
      : [],
  }
}

/**
 * Move the waiting turns of one stored entry, or of a placeholder's delivery,
 * to their rows' new ids. An entry that names none is returned as it is.
 */
export function withStillParkedIds<T extends object>(entry: T, map: (id: string) => string): T {
  const ids = (entry as { stillParked?: unknown }).stillParked
  if (!Array.isArray(ids)) return entry
  return { ...entry, stillParked: ids.map((id) => (typeof id === 'string' ? map(id) : id)) }
}

/**
 * The checkpoint to store once `placeholder` has its reply, or null when the
 * stored one stands: it describes a later bundle of the same character, which
 * already carried everything this one did.
 */
export function checkpointAfterPaste(
  stored: unknown,
  placeholder: Pick<MessageEvent, 'id' | 'createdAt' | 'pendingExternalDelivery'>,
): CourierCheckpoint | null {
  const current = readCourierCheckpoint(stored)
  if (current && current.renderedAt > placeholder.createdAt) return null
  return {
    lastResolvedMessageId: placeholder.id,
    renderedAt: placeholder.createdAt,
    stillParked: placeholder.pendingExternalDelivery?.stillParked ?? [],
  }
}
