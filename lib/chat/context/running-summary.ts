/**
 * May a seat read the chat's running summary?
 *
 * The Librarian posts the summary to the whole room, after a fold, and its row
 * is therefore newer than any seat's history cut (`historyCutFor`). What it
 * *tells* is not: a fold starts at the first turn, so for a seat that joined
 * without the history it describes what was said before the seat arrived. The
 * time-based cut cannot see that, so the question is asked here, of what the
 * summary covers.
 *
 * Withholding the row is half the answer. The turns a summary absorbed are
 * left out of the history sent (`turnHistoryRows`), so a seat that is not
 * given the summary must keep them, or it loses the ones it heard. `withheld`
 * tells the caller to do so; it is decided by coverage, not by whether a
 * summary row was found.
 *
 * Read the rows as stored: the opaque-body swap and the re-roling of Staff
 * rows erase the marks this looks for.
 */

import { isEstablishedFact } from '@/lib/chat/established-fact'
import { logger } from '@/lib/logger'
import { SUMMARY_CONTENT_PREFIX } from '@/lib/services/librarian-notifications/writer'

interface SummaryReadableRow {
  type?: string
  id?: string
  content?: string | null
  createdAt?: string | null
  systemSender?: string | null
  systemKind?: string | null
  summaryAnchor?: unknown
  isEstablishedFact?: boolean | null
}

/** The Librarian's posted running summary, rows from before it had a kind included. */
export function isRunningSummaryRow(row: SummaryReadableRow): boolean {
  if (row.systemSender !== 'librarian') return false
  return row.systemKind === 'summary'
    || !!row.summaryAnchor
    || (typeof row.content === 'string' && row.content.startsWith(SUMMARY_CONTENT_PREFIX))
}

/**
 * Does the running summary tell of anything from before the cut? With the
 * folded rows recorded (`chats.summaryAnchorMessageIds`), it does when one of
 * them is older than the cut, or when none of them can be found to ask. With
 * none recorded (an old or a continued chat), any older row counts. An
 * established fact does not: everybody knows it.
 */
export function summaryReachesPastCut(
  rows: ReadonlyArray<SummaryReadableRow>,
  historyCut: string | null,
  summaryAnchorIds: ReadonlyArray<string>,
): boolean {
  if (!historyCut) return false
  const cut = Date.parse(historyCut)
  const anchors = new Set(summaryAnchorIds)
  const covered = anchors.size > 0 ? rows.filter(r => !!r.id && anchors.has(r.id)) : rows
  if (anchors.size > 0 && covered.length === 0) return true
  return covered.some(r => !!r.createdAt && Date.parse(r.createdAt) < cut && !isEstablishedFact(r))
}

/**
 * The rows without a running summary the seat may not read. With `withheld`,
 * the caller must not leave the folded rows out of the seat's history.
 */
export function withoutSummaryPastCut<T extends object>(
  rows: T[],
  historyCut: string | null,
  summaryAnchorIds: ReadonlyArray<string> | null | undefined,
  context: { chatId: string; participantId?: string; via: string },
): { rows: T[]; withheld: boolean } {
  if (!summaryReachesPastCut(rows, historyCut, summaryAnchorIds ?? [])) return { rows, withheld: false }
  const kept = rows.filter(r => !isRunningSummaryRow(r as SummaryReadableRow))
  if (kept.length < rows.length) {
    logger.debug('[RunningSummary] Withheld the running summary: it covers turns from before the seat\'s history begins', {
      ...context,
      historyCut,
      withheldRows: rows.length - kept.length,
    })
  }
  return { rows: kept, withheld: true }
}
