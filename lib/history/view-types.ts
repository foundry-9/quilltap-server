/**
 * The shapes the history card reads, safe for the client to import (types
 * only; no server code).
 *
 * @module history/view-types
 */

import type { History, HistoryFiling } from '@/lib/schemas/history.types'

/** A filing as the card shows it: the row, and whether its document is still there. */
export interface HistoryFilingView extends HistoryFiling {
  /** For an entry: false when the document was deleted or moved in the Scriptorium. */
  documentPresent: boolean
}

/** What the history card reads. */
export interface HistoryView {
  history: History | null
  storeName: string | null
  storeMountPointId: string | null
  /** Why the store cannot take a write, when it cannot. */
  storeRefusal: string | null
  sweepInFlight: boolean
  filings: HistoryFilingView[]
  /** Standing facts' length in words, against the cap. */
  standingWords: number
  /** The standing facts as they stand now (frontmatter included), for a proposal's diff. */
  standingText: string
  standingCapWords: number
}
