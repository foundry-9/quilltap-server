'use client'

import type { RunProgress } from './useGlobalSearchReplace'

interface Props {
  progress: RunProgress
  /** A stop has been asked for; the run ends before its next record. */
  stopping: boolean
  /** The run was already going when the page loaded. */
  reattached: boolean
  onStop: () => void
}

export function ProgressPanel({ progress, stopping, reattached, onStop }: Props) {
  const percent = progress.of > 0 ? Math.min(100, Math.round((progress.done / progress.of) * 100)) : 0
  const step = progress.label ?? 'Starting the replacement…'
  const counts =
    progress.label && progress.of > 0
      ? ` — ${progress.done.toLocaleString('en-US')} of ${progress.of.toLocaleString('en-US')}`
      : ''

  return (
    <section className="qt-panel p-4 flex flex-col gap-2" aria-label="Replacement progress">
      {/* Only the step is announced; the progress bar carries the counts, and
          a live region that changed on every tick would never stop talking. */}
      <p className="qt-text">
        <span aria-live="polite">{step}</span>
        <span aria-hidden="true">{counts}</span>
      </p>
      <div
        className="qt-progress"
        role="progressbar"
        aria-label="Records handled in this class"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="qt-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      {progress.total > 0 && progress.index > 0 && (
        <p className="qt-text-xs qt-text-secondary">
          step {progress.index} of {progress.total}
        </p>
      )}
      {reattached && (
        <p className="qt-text-xs qt-text-secondary">
          This replacement was already under way when the page opened. Its terms are shown above.
        </p>
      )}
      <div>
        <button
          type="button"
          className="qt-button qt-button-secondary"
          disabled={stopping}
          onClick={onStop}
        >
          {stopping ? 'Stopping…' : 'Stop'}
        </button>
        {stopping && (
          <p className="qt-text-xs qt-text-secondary mt-1" aria-live="polite">
            The replacement will stop after the record it is on. What it has already rewritten stays rewritten.
          </p>
        )}
      </div>
    </section>
  )
}
