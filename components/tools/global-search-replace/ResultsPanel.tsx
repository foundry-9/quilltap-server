'use client'

import { useId, useState } from 'react'
import { countOfTarget, findReplaceTarget } from '@/lib/search-replace/targets'
import type { GlobalReplaceResult, TargetOutcome } from '@/lib/search-replace/types'

function OutcomeRow({ outcome }: { outcome: TargetOutcome }) {
  const [open, setOpen] = useState(false)
  const errorsId = useId()
  const label = findReplaceTarget(outcome.id)?.label ?? outcome.id
  const occurrences = `${outcome.occurrences.toLocaleString('en-US')} ${outcome.occurrences === 1 ? 'occurrence' : 'occurrences'}`

  return (
    <li className="py-3 border-b qt-border-default/60 last:border-b-0">
      <p className="qt-text-label">{label}</p>
      <p className="qt-text-small">
        {countOfTarget(outcome.id, outcome.recordsChanged)} changed · {occurrences}
      </p>
      {outcome.reembedded > 0 && (
        <p className="qt-text-xs qt-text-secondary">{outcome.reembedded.toLocaleString('en-US')} re-embedded</p>
      )}
      {outcome.reembedQueued > 0 && (
        <p className="qt-text-xs qt-text-secondary">
          {outcome.reembedQueued.toLocaleString('en-US')} queued for re-embedding
        </p>
      )}
      {outcome.notes.map((note) => (
        <p key={note} className="qt-text-xs qt-text-secondary">{note}</p>
      ))}
      {outcome.errorCount > 0 && (
        <div className="mt-1">
          <p className="qt-text-small qt-text-destructive">
            {outcome.errorCount.toLocaleString('en-US')} {outcome.errorCount === 1 ? 'error' : 'errors'}
          </p>
          {outcome.errors.length > 0 && (
            <>
              <button
                type="button"
                className="qt-link qt-text-small"
                aria-expanded={open}
                aria-controls={errorsId}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? 'Hide errors' : 'Show errors'}
              </button>
              <ul id={errorsId} hidden={!open} className="qt-text-small list-disc list-inside">
                {outcome.errors.map((message, i) => (
                  <li key={`${i}-${message}`}>{message}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </li>
  )
}

interface Props {
  result: GlobalReplaceResult
  onStartAgain: () => void
}

export function ResultsPanel({ result, onStartAgain }: Props) {
  const seconds = (result.durationMs / 1000).toFixed(1)
  return (
    <section className="qt-card" aria-labelledby="sr-results-heading">
      <div className="qt-card-header">
        <h2 id="sr-results-heading" className="qt-card-title">The Ledger</h2>
      </div>
      <p className="qt-card-description mb-4" aria-live="polite">
          {result.totalOccurrences.toLocaleString('en-US')} {result.totalOccurrences === 1 ? 'occurrence' : 'occurrences'} replaced in{' '}
          {result.totalRecordsChanged.toLocaleString('en-US')} {result.totalRecordsChanged === 1 ? 'record' : 'records'}
          {result.totalErrors > 0 ? `, with ${result.totalErrors.toLocaleString('en-US')} ${result.totalErrors === 1 ? 'error' : 'errors'}` : ''}
          , in {seconds} seconds.
          {result.stopped ? ' The replacement was stopped before it finished; the rest was left as it was.' : ''}
      </p>
      <div className="qt-card-body flex flex-col gap-3">
        <ul>
          {result.targets.map((outcome) => (
            <OutcomeRow key={outcome.id} outcome={outcome} />
          ))}
        </ul>
        <div>
          <button type="button" className="qt-button qt-button-secondary" onClick={onStartAgain}>
            Start again
          </button>
        </div>
      </div>
    </section>
  )
}
