/**
 * What the Library's global Search & Replace page knows without its framework:
 * its sentences, its progress, what a preview adds up to over the checked
 * classes, and which caches a replace makes stale. Used by
 * `web/src/app/surfaces/search-replace/`.
 *
 * @module lib/ui/search-replace/global-replace
 */

import { queryKeys } from '@/lib/query/keys'
import {
  REPLACE_TARGET_IDS,
  countOfTarget,
  type ReplaceTargetId,
} from '@/lib/search-replace/targets'
import type { GlobalReplacePreview, TargetPreview } from '@/lib/search-replace/types'

/** How often a re-attached page asks whether the run it is watching has ended. */
export const REATTACH_POLL_MS = 2000

/** The run finished while the page could not hear it: how the ledger reads. */
export const PARTIAL_RUN_WARNING = 'Some records may already have been rewritten; search again to see what remains.'

/**
 * A replace refused with 409 because another of the Library's was already
 * running: nothing of ours was written, so no partial-run warning. The page
 * follows that run, so this is said only once it has found it; a replace in
 * one chat or character cannot be followed, and the server's words stand (#798).
 */
export const ALREADY_RUNNING_NOTICE =
  'Another replacement was already under way, so yours was not started and nothing of it was written. ' +
  'The page now follows the one that is running; search again once it has finished.'

/** A Stop that did not reach the run, which goes on; the button can be pressed again. */
export const STOP_FAILED = 'The order to halt never reached the presses, and the replacement rolls on. Do press Stop again.'

/** A Stop refused with 409: the server knew of no run at that moment. */
export const NOTHING_TO_STOP =
  'The presses report nothing to halt: the replacement had either just finished or not yet begun. If it is still going, press Stop again.'

export interface RunProgress {
  targetId: ReplaceTargetId | null
  label: string | null
  /** 1-based position of the running class, and how many will run. */
  index: number
  total: number
  done: number
  of: number
}

export const IDLE_PROGRESS: RunProgress = { targetId: null, label: null, index: 0, total: 0, done: 0, of: 0 }

export const ALL_CHECKED: ReadonlySet<ReplaceTargetId> = new Set(REPLACE_TARGET_IDS)

/** Every cache that can be showing text a replace may have rewritten. */
export const REWRITTEN_NAMESPACES = [
  queryKeys.chats.all,
  queryKeys.characters.all,
  queryKeys.memories.all,
  queryKeys.projects.all,
  queryKeys.groups.all,
  queryKeys.mountPoints.all,
  queryKeys.documents.all,
  queryKeys.files.all,
  queryKeys.scenarios.all,
  queryKeys.wardrobe.all,
  queryKeys.inventory.all,
  queryKeys.atlas.all,
  queryKeys.disguises.all,
  queryKeys.mailbox.all,
  queryKeys.home.all,
  queryKeys.uiSearch.all,
] as const

/** What a replace will do, over the checked classes only. */
export interface ReplaceSummary {
  occurrences: number
  records: number
  classes: number
}

export function summarizeChecked(
  preview: GlobalReplacePreview | null,
  checked: ReadonlySet<ReplaceTargetId>,
): ReplaceSummary {
  const summary: ReplaceSummary = { occurrences: 0, records: 0, classes: 0 }
  for (const target of preview?.targets ?? []) {
    if (!checked.has(target.id) || target.records <= 0) continue
    summary.occurrences += target.occurrences
    summary.records += target.records
    summary.classes += 1
  }
  return summary
}

/** "12 messages · 31 occurrences", or "Nothing found". */
export function describeFound(id: ReplaceTargetId, found: TargetPreview): string {
  if (found.records === 0) return 'Nothing found'
  const occurrences = `${found.occurrences.toLocaleString('en-US')} ${found.occurrences === 1 ? 'occurrence' : 'occurrences'}`
  return `${countOfTarget(id, found.records)} · ${occurrences}`
}
