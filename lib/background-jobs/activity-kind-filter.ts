/**
 * The Tasks Queue's kind filter value: one activity kind, or All.
 *
 * Client-safe.
 *
 * @module lib/background-jobs/activity-kind-filter
 */

import { isActivityKind, type ActivityKind } from '@/lib/background-jobs/activity-kinds'

export type KindFilter = ActivityKind | 'all'

/** The filter a deep link's `kind` asks for: a known kind, else All. */
export function kindFilterFrom(value: string | null | undefined): KindFilter {
  return isActivityKind(value) ? value : 'all'
}
