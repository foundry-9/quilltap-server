'use client'

import type { GlobalSearchReplaceState } from './useGlobalSearchReplace'

type Props = Pick<GlobalSearchReplaceState, 'preview' | 'summary' | 'canReplace' | 'replace' | 'running'>

export function ActionBar({ preview, summary, canReplace, replace, running }: Props) {
  let text = 'Run a search first, and the tally of what would change will appear here.'
  if (preview) {
    text =
      summary.occurrences === 0
        ? 'Nothing in the chosen classes would change.'
        : `${summary.occurrences.toLocaleString('en-US')} ${summary.occurrences === 1 ? 'occurrence' : 'occurrences'} in ` +
          `${summary.records.toLocaleString('en-US')} ${summary.records === 1 ? 'record' : 'records'} across ` +
          `${summary.classes} ${summary.classes === 1 ? 'class' : 'classes'}.`
  }

  return (
    <div className="qt-panel flex flex-wrap items-center justify-between gap-4 p-4">
      <p className="qt-text" id="sr-summary">{text}</p>
      <button
        type="button"
        className="qt-button qt-button-destructive"
        disabled={!canReplace || running}
        aria-describedby="sr-summary"
        onClick={() => void replace()}
      >
        Replace…
      </button>
    </div>
  )
}
