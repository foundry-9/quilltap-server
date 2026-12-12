'use client'

/**
 * Search & Replace Page
 *
 * The Library's global find-and-replace: name a term and its replacement, take
 * a census of every class of record that holds it, choose the classes, and
 * run the replacement. One scrolling page, not a wizard.
 */

import { useSubsystemBackgroundStyle } from '@/components/providers/theme-provider'
import {
  ActionBar,
  ClassesCard,
  ProgressPanel,
  ResultsPanel,
  TermsCard,
  useGlobalSearchReplace,
} from '@/components/tools/global-search-replace'
import { PageTitle } from '@/components/layout/PageTitle'

export function SearchReplaceView() {
  const bgStyle = useSubsystemBackgroundStyle('commonplace-book')
  const state = useGlobalSearchReplace()

  return (
    <div className="qt-page-container qt-text" style={bgStyle}>
      <div className="border-b qt-border-default/60 pb-6">
        <PageTitle kind="search-replace" className="qt-heading-1 leading-tight" />
        <p className="qt-text-small qt-text-secondary mt-1">
          One term, one substitute, and the whole household set right in a single sweep
        </p>
      </div>

      <div className="mt-6 flex flex-col gap-6">
        <TermsCard {...state} />
        <ClassesCard {...state} />
        <ActionBar {...state} />
        {state.running && (
          <ProgressPanel
            progress={state.progress}
            stopping={state.stopping}
            reattached={state.reattached}
            onStop={() => void state.stop()}
          />
        )}
        {state.runError && (
          <div className="qt-alert qt-alert-error" role="alert">{state.runError}</div>
        )}
        {state.result && <ResultsPanel result={state.result} onStartAgain={state.startAgain} />}
      </div>
    </div>
  )
}
