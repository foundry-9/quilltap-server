'use client'

import { GLOBAL_REPLACE_MAX_TEXT_LENGTH } from '@/lib/search-replace/types'
import type { GlobalSearchReplaceState } from './useGlobalSearchReplace'

type Props = Pick<
  GlobalSearchReplaceState,
  | 'searchText'
  | 'setSearchText'
  | 'replaceText'
  | 'setReplaceText'
  | 'caseSensitive'
  | 'setCaseSensitive'
  | 'wholeWord'
  | 'setWholeWord'
  | 'canSearch'
  | 'searching'
  | 'running'
  | 'search'
>

export function TermsCard(props: Props) {
  const { searchText, replaceText, caseSensitive, wholeWord, canSearch, searching, running } = props

  const onEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void props.search()
  }

  return (
    <section className="qt-card" aria-labelledby="sr-terms-heading">
      <div className="qt-card-header">
        <h2 id="sr-terms-heading" className="qt-card-title">The Terms</h2>
      </div>
      <p className="qt-card-description mb-4">
        Name the phrase to be hunted down and what should stand in its place. Nothing is touched until you say so.
      </p>
      <div className="qt-card-body flex flex-col gap-4">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="sr-find" className="qt-label">Find</label>
            <input
              id="sr-find"
              type="text"
              className="qt-input"
              value={searchText}
              maxLength={GLOBAL_REPLACE_MAX_TEXT_LENGTH}
              disabled={running}
              onChange={(e) => props.setSearchText(e.target.value)}
              onKeyDown={onEnter}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="sr-replace" className="qt-label">Replace with</label>
            <input
              id="sr-replace"
              type="text"
              className="qt-input"
              value={replaceText}
              maxLength={GLOBAL_REPLACE_MAX_TEXT_LENGTH}
              disabled={running}
              aria-describedby="sr-replace-hint"
              onChange={(e) => props.setReplaceText(e.target.value)}
              onKeyDown={onEnter}
            />
            <p id="sr-replace-hint" className="qt-text-xs qt-text-secondary">
              Leave this empty to delete the term outright.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex items-center gap-2">
            <input
              id="sr-case"
              type="checkbox"
              className="qt-checkbox"
              checked={caseSensitive}
              disabled={running}
              onChange={(e) => props.setCaseSensitive(e.target.checked)}
            />
            <label htmlFor="sr-case" className="qt-text-small">Match case</label>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="sr-whole"
              type="checkbox"
              className="qt-checkbox"
              checked={wholeWord}
              disabled={running}
              onChange={(e) => props.setWholeWord(e.target.checked)}
            />
            <label htmlFor="sr-whole" className="qt-text-small">Whole words only</label>
          </div>
          <button
            type="button"
            className="qt-button qt-button-primary ml-auto"
            disabled={!canSearch}
            onClick={() => void props.search()}
          >
            {searching ? 'Searching…' : 'Search'}
          </button>
        </div>
      </div>
    </section>
  )
}
