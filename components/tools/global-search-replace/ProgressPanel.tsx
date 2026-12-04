'use client'

import type { RunProgress } from './useGlobalSearchReplace'

export function ProgressPanel({ progress }: { progress: RunProgress }) {
  const percent = progress.of > 0 ? Math.min(100, Math.round((progress.done / progress.of) * 100)) : 0
  const status = progress.label
    ? progress.of > 0
      ? `${progress.label} — ${progress.done.toLocaleString('en-US')} of ${progress.of.toLocaleString('en-US')}`
      : progress.label
    : 'Starting the replacement…'

  return (
    <section className="qt-panel p-4 flex flex-col gap-2" aria-label="Replacement progress">
      <p className="qt-text" aria-live="polite">{status}</p>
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
    </section>
  )
}
