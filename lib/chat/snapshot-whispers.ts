/**
 * Which Staff lines are snapshots: lines the app itself takes out of the chat
 * when it posts a fresher copy (`sweepPriorWhispers`, and the sweep of the
 * running summary in `lib/chat/context-summary.ts`). Nobody said them, and one
 * that goes changes nothing that was said, so a check that the chat still reads
 * as it did (`coverageOf`, `lib/chat/context/compression.ts`) looks past them.
 *
 * `sweepPriorWhispers` takes a key of this table, so a new kind that is swept is
 * a kind that is looked past.
 */

import { isRunningSummaryRow } from '@/lib/chat/context/running-summary'

interface StaffRow {
  systemSender?: string | null
  systemKind?: string | null
}

export const SNAPSHOT_WHISPERS = {
  /** Aurora's Core whisper. */
  core: (m: StaffRow) => m.systemSender === 'aurora' && m.systemKind === 'core-whisper',
  /** The Commonplace Book's whisper of a turn. */
  recall: (m: StaffRow) => m.systemSender === 'commonplaceBook' && m.systemKind !== 'relevant-conversations',
  /** The past conversations the Commonplace Book lists at a fold. */
  'relevant-conversations': (m: StaffRow) => m.systemSender === 'commonplaceBook' && m.systemKind === 'relevant-conversations',
} satisfies Record<string, (m: StaffRow) => boolean>

export type SnapshotWhisperKind = keyof typeof SNAPSHOT_WHISPERS

/** A line that a fresher copy replaces. Read the row as stored: normalization erases its sender. */
export function isSnapshotRow(m: Parameters<typeof isRunningSummaryRow>[0]): boolean {
  return isRunningSummaryRow(m) || Object.values(SNAPSHOT_WHISPERS).some(isKind => isKind(m))
}
