'use client'

import { useId, useState } from 'react'
import type { ReplaceTargetDefinition, ReplaceTargetId } from '@/lib/search-replace/targets'
import type { TargetPreview } from '@/lib/search-replace/types'
import { describeFound } from './useGlobalSearchReplace'

const REEMBED_BADGE = {
  immediate: { text: 'Re-embeds at once', className: 'qt-badge qt-badge-info' },
  queued: { text: 'Re-embedding queued', className: 'qt-badge qt-badge-secondary' },
  none: { text: 'No embeddings', className: 'qt-badge qt-badge-outline' },
} as const

interface Props {
  target: ReplaceTargetDefinition<ReplaceTargetId>
  checked: boolean
  disabled: boolean
  replaceText: string
  /** Applies the replace to the text around a sample's match, so "becomes" shows every occurrence changed. */
  rewrite: (text: string) => string
  found: TargetPreview | undefined
  onToggle: (id: ReplaceTargetId, on: boolean) => void
}

export function TargetRow({ target, checked, disabled, replaceText, rewrite, found, onToggle }: Props) {
  const [open, setOpen] = useState(false)
  const baseId = useId()
  const checkId = `${baseId}-check`
  const samplesId = `${baseId}-samples`
  const badge = REEMBED_BADGE[target.reembed]

  return (
    <li className="py-3 border-b qt-border-default/60 last:border-b-0">
      <div className="flex items-start gap-3">
        <input
          id={checkId}
          type="checkbox"
          className="qt-checkbox mt-1"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onToggle(target.id, e.target.checked)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={checkId} className="qt-text-label">{target.label}</label>
            <span className={badge.className}>{badge.text}</span>
          </div>
          <p className="qt-text-small qt-text-secondary">{target.description}</p>
          <p className="qt-text-xs qt-text-secondary">{target.reembedNote}</p>

          {found && (
            <div className="mt-2">
              <p className={found.records === 0 ? 'qt-text-small qt-text-secondary' : 'qt-text-label'}>
                {describeFound(target.id, found)}
              </p>
              {found.notes.map((note) => (
                <p key={note} className="qt-text-xs qt-text-secondary">{note}</p>
              ))}
              {found.samples.length > 0 && (
                <>
                  <button
                    type="button"
                    className="qt-link qt-text-small mt-1"
                    aria-expanded={open}
                    aria-controls={samplesId}
                    onClick={() => setOpen((v) => !v)}
                  >
                    {open ? 'Hide samples' : 'Show samples'}
                  </button>
                  <ul id={samplesId} hidden={!open} className="mt-2 flex flex-col gap-2">
                    {found.samples.map((sample, i) => (
                      <li key={`${sample.location}-${i}`} className="qt-text-small">
                        <span className="qt-text-secondary">
                          {sample.location}
                          {sample.field ? ` (${sample.field})` : ''}
                        </span>
                        <div>
                          {sample.excerpt.before}
                          <mark className="qt-highlight">{sample.excerpt.match}</mark>
                          {sample.excerpt.after}
                        </div>
                        <div className="qt-text-secondary">
                          becomes: {rewrite(sample.excerpt.before)}
                          <mark className="qt-highlight">{replaceText}</mark>
                          {rewrite(sample.excerpt.after)}
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  )
}
