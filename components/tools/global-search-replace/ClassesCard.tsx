'use client'

import { useMemo } from 'react'
import { REPLACE_TARGETS, REPLACE_TARGET_GROUPS } from '@/lib/search-replace/targets'
import { createTextMatcher } from '@/lib/search-replace/text-matcher'
import { TargetRow } from './TargetRow'
import type { GlobalSearchReplaceState } from './useGlobalSearchReplace'

type Props = Pick<
  GlobalSearchReplaceState,
  | 'checked'
  | 'toggleTarget'
  | 'selectAll'
  | 'selectNone'
  | 'previewById'
  | 'running'
  | 'searchText'
  | 'replaceText'
  | 'caseSensitive'
  | 'wholeWord'
  | 'searchError'
>

export function ClassesCard({
  checked,
  toggleTarget,
  selectAll,
  selectNone,
  previewById,
  running,
  searchText,
  replaceText,
  caseSensitive,
  wholeWord,
  searchError,
}: Props) {
  // The same matcher the server replaces with. A preview is only ever shown
  // for the inputs as they stand, so this describes the samples on screen.
  const rewrite = useMemo(() => {
    const matcher = createTextMatcher(searchText, replaceText, { caseSensitive, wholeWord })
    return (text: string) => matcher.replace(text).text
  }, [searchText, replaceText, caseSensitive, wholeWord])

  return (
    <section className="qt-card" aria-labelledby="sr-classes-heading">
      <div className="qt-card-header flex-wrap gap-2">
        <h2 id="sr-classes-heading" className="qt-card-title">The Shelves</h2>
        <div className="flex gap-2">
          <button type="button" className="qt-button qt-button-secondary qt-button-sm" disabled={running} onClick={selectAll}>
            Select all
          </button>
          <button type="button" className="qt-button qt-button-secondary qt-button-sm" disabled={running} onClick={selectNone}>
            Select none
          </button>
        </div>
      </div>
      <p className="qt-card-description mb-4">
        Choose which kinds of record may be rewritten. Switching a shelf on or off needs no fresh search.
      </p>
      <div className="qt-card-body flex flex-col gap-4">
        {searchError && (
          <div className="qt-alert qt-alert-error" role="alert">{searchError}</div>
        )}
        {REPLACE_TARGET_GROUPS.map((group) => (
          <fieldset key={group.id} className="border-0 p-0 m-0 min-w-0">
            <legend className="qt-text-label mb-1">{group.label}</legend>
            <ul>
              {REPLACE_TARGETS.filter((t) => t.group === group.id).map((target) => (
                <TargetRow
                  key={target.id}
                  target={target}
                  checked={checked.has(target.id)}
                  disabled={running}
                  replaceText={replaceText}
                  rewrite={rewrite}
                  found={previewById.get(target.id)}
                  onToggle={toggleTarget}
                />
              ))}
            </ul>
          </fieldset>
        ))}
      </div>
    </section>
  )
}
