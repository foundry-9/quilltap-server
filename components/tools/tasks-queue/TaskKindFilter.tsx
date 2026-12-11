'use client'

/**
 * The Tasks Queue's kind filter: All, then the five activity kinds by their
 * plain names (`ACTIVITY_CHIPS`), the same grouping the toolbar chips count.
 * A select shows the chosen name, so a touch screen (no tooltips) still says
 * what the list is filtered to.
 *
 * @module components/tools/tasks-queue/TaskKindFilter
 */

import { useId } from 'react'
import { ACTIVITY_CHIPS, isActivityKind, type ActivityKind } from '@/lib/background-jobs/activity-kinds'

export type KindFilter = ActivityKind | 'all'

/** The filter a deep link's `kind` asks for: a known kind, else All. */
export function kindFilterFrom(value: string | null | undefined): KindFilter {
  return isActivityKind(value) ? value : 'all'
}

interface TaskKindFilterProps {
  value: KindFilter
  onChange: (value: KindFilter) => void
}

export function TaskKindFilter({ value, onChange }: TaskKindFilterProps) {
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="qt-text-small">
        Kind of work
      </label>
      <select
        id={id}
        className="qt-select"
        value={value}
        onChange={(e) => onChange(kindFilterFrom(e.target.value))}
      >
        <option value="all">All</option>
        {ACTIVITY_CHIPS.map((chip) => (
          <option key={chip.kind} value={chip.kind}>
            {chip.name}
          </option>
        ))}
      </select>
    </div>
  )
}
