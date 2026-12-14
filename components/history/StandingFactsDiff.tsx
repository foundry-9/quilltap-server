'use client'

/**
 * A proposed change to a history's standing facts: the line diff against the
 * file as it stands, and the proposed text, editable. Used by the history
 * card (a sweep's pending proposal) and by the close dialog (a close's).
 *
 * @module components/history/StandingFactsDiff
 */

import { useMemo } from 'react'
import { diffLines } from '@/lib/doc-edit/line-diff'

interface StandingFactsDiffProps {
  /** The file as it stands now. */
  current: string
  /** The proposed file (editable). */
  proposed: string
  onProposedChange?: (text: string) => void
  /** Accessible name for the text area. */
  label: string
  /** Words in the proposal, against the cap: warns above it. */
  capWords?: number
}

function bodyOf(text: string): string {
  if (!text.startsWith('---\n')) return text
  const end = text.indexOf('\n---', 4)
  return end === -1 ? text : text.slice(end + 4).replace(/^\n/, '')
}

export function StandingFactsDiff({ current, proposed, onProposedChange, label, capWords }: StandingFactsDiffProps) {
  const ops = useMemo(
    () => diffLines(bodyOf(current).trimEnd().split('\n'), bodyOf(proposed).trimEnd().split('\n')),
    [current, proposed],
  )
  const words = useMemo(() => bodyOf(proposed).split(/\s+/).filter(Boolean).length, [proposed])
  const changed = ops.some(op => op.type !== 'equal')

  return (
    <div className="space-y-2">
      <div className="qt-text-small qt-text-secondary">Changes against the standing facts as they are now:</div>
      <pre className="qt-code-block text-xs max-h-60 overflow-auto whitespace-pre-wrap" aria-label="Proposed changes">
        {changed
          ? ops.map((op, i) => (
              <div
                key={i}
                className={op.type === 'ins' ? 'qt-text-success' : op.type === 'del' ? 'qt-text-destructive line-through' : 'qt-text-secondary'}
              >
                {op.type === 'ins' ? '+ ' : op.type === 'del' ? '− ' : '  '}
                {op.line || ' '}
              </div>
            ))
          : 'No change.'}
      </pre>
      {onProposedChange && (
        <textarea
          aria-label={label}
          className="qt-textarea w-full font-mono text-xs"
          rows={8}
          value={proposed}
          onChange={e => onProposedChange(e.target.value)}
        />
      )}
      {capWords !== undefined && words > capWords && (
        <p className="qt-text-small qt-text-warning">
          {words} words: over the {capWords}-word cap. Every character in scope carries this file in every prompt.
        </p>
      )}
    </div>
  )
}
