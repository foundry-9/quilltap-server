'use client'

/**
 * AggregateKeyField — the key box of an `inventoryAggregate` chip, with a
 * small Insert-key helper that fills in a `<scope>.<field>` skeleton.
 *
 * Shared by the gate and the outcome table: the key is literal in both, so
 * the widget is the same.
 */

import { AGGREGATE_KEY_SKELETONS, AGGREGATE_KEY_TITLE, aggregateKeyFromSkeleton } from '@/lib/ui/custom-tools/conditions'

interface AggregateKeyFieldProps {
  value: string
  onChange: (next: string) => void
  disabled?: boolean
}

export function AggregateKeyField({ value, onChange, disabled = false }: Readonly<AggregateKeyFieldProps>) {
  return (
    <>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="equipped.metadata.toolVersion.max"
        disabled={disabled}
        className={`qt-input w-56 text-sm ${value.trim() === '' ? 'qt-input-error' : ''}`}
        aria-label="Inventory aggregate key"
        title={AGGREGATE_KEY_TITLE}
      />
      <select
        value=""
        onChange={(e) => {
          const skeleton = e.target.value
          if (skeleton) onChange(aggregateKeyFromSkeleton(skeleton, value))
        }}
        disabled={disabled}
        className="qt-select qt-select-sm w-24 shrink-0"
        aria-label="Insert an aggregate key"
        title="Fill the box with a scope and a field; type the metadata key yourself."
      >
        <option value="">Insert key…</option>
        {AGGREGATE_KEY_SKELETONS.map((skeleton) => (
          <option key={skeleton} value={skeleton}>
            {skeleton}
          </option>
        ))}
      </select>
    </>
  )
}

export default AggregateKeyField
