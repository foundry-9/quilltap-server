'use client'

/**
 * The attempt log (#595) and the session's gallery (#593) in one list: one
 * entry per press of Generate, newest first. An entry says which profile,
 * provider and model were asked, with which changed options and prompt; while
 * it runs, the stage it has reached and for how long; once done, the pictures
 * (tickable, where they can be kept) and the prompt actually sent, or the
 * stage it failed at, what kind of failure it was in plain words, the
 * provider's own message and how long it ran.
 *
 * @module components/images/generator/GenerationAttemptLog
 */

import { useEffect, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { Spinner } from '@/components/ui/Spinner'
import { IMAGE_GENERATION_STAGE_LABELS } from '@/lib/image-gen/generation-record'
import type { GeneratedImageFile } from '@/components/images/generate-image'
import type { GenerationAttempt } from './use-generation-session'

interface GenerationAttemptLogProps {
  attempts: GenerationAttempt[]
  /** Offer a tick box on each picture (the Salon's dialog). */
  selectable: boolean
  selected: ReadonlySet<string>
  onToggleSelected: (imageId: string) => void
  onView: (image: GeneratedImageFile) => void
  onDownload?: (image: GeneratedImageFile) => void
  /** Said when the log is empty. */
  emptyMessage: string
}

/** "4.2 s", "1 min 12 s". */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`
}

/** Ticks once a second while `active`, for running clocks. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function optionText(value: unknown): string {
  if (value === null) return '(cleared)'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

function AttemptEntry({
  attempt,
  selectable,
  selected,
  onToggleSelected,
  onView,
  onDownload,
}: Omit<GenerationAttemptLogProps, 'attempts' | 'emptyMessage'> & { attempt: GenerationAttempt }) {
  const running = attempt.status === 'running'
  const now = useNow(running)
  const options = Object.entries(attempt.options)
  const failure = attempt.failure ?? null

  return (
    <li
      className="qt-card p-3 space-y-2"
      aria-busy={running}
      data-testid="generation-attempt"
      data-status={attempt.status}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {running ? (
            <Spinner className="h-4 w-4 flex-shrink-0" />
          ) : attempt.status === 'succeeded' ? (
            <Icon name="check-circle" className="w-4 h-4 flex-shrink-0 qt-text-success" aria-label="Succeeded" />
          ) : (
            <Icon name="alert-circle" className="w-4 h-4 flex-shrink-0 qt-text-destructive" aria-label="Failed" />
          )}
          <div className="min-w-0">
            <div className="qt-text-small font-medium truncate">{attempt.profileName}</div>
            <div className="qt-text-xs qt-text-secondary truncate">
              {attempt.provider} · {attempt.model}
              {attempt.useScene && ' · from the scene'}
              {attempt.count > 1 && ` · ${attempt.count} pictures`}
            </div>
          </div>
        </div>
        <div className="qt-text-xs qt-text-secondary text-right flex-shrink-0">
          <div>{new Date(attempt.startedAt).toLocaleTimeString()}</div>
          {running ? (
            <div>{formatDuration(now - attempt.startedAt)}</div>
          ) : attempt.durationMs !== undefined ? (
            <div>{formatDuration(attempt.durationMs)}</div>
          ) : null}
        </div>
      </div>

      {options.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Options changed for this picture">
          {options.map(([key, value]) => (
            <span key={key} className="qt-badge qt-text-xs">
              {key}: {optionText(value)}
            </span>
          ))}
        </div>
      )}

      <p className="qt-text-small whitespace-pre-wrap break-words">{attempt.prompt}</p>

      {running && (
        <div className="qt-text-small qt-text-secondary" role="status">
          {attempt.stageLabel || IMAGE_GENERATION_STAGE_LABELS[attempt.stage]}
          {' — '}
          {formatDuration(now - attempt.stageStartedAt)}
        </div>
      )}

      {attempt.answeredBy && (
        <p className="qt-text-xs qt-text-secondary">
          The Concierge rerouted this one: painted by {attempt.answeredBy.profileName}
          {attempt.answeredBy.model ? ` (${attempt.answeredBy.model})` : ''}.
        </p>
      )}

      {attempt.sentPrompt && attempt.sentPrompt !== attempt.prompt.trim() && (
        <details>
          <summary className="cursor-pointer qt-text-xs qt-text-secondary">
            {attempt.useScene ? 'The prompt crafted from the scene' : 'The prompt as sent'}
          </summary>
          <p className="mt-1 qt-text-xs whitespace-pre-wrap break-words">{attempt.sentPrompt}</p>
        </details>
      )}

      {attempt.status === 'failed' && (
        <div className="qt-text-small space-y-1" role="alert">
          <div className="font-medium qt-text-destructive">
            {failure
              ? `Failed while ${IMAGE_GENERATION_STAGE_LABELS[failure.stage].toLowerCase()}: ${failure.summary}`
              : attempt.error}
          </div>
          {failure?.detail && (
            <div className="qt-text-xs qt-text-secondary break-words">
              The provider said: {failure.detail}
            </div>
          )}
          {!failure?.detail && failure && attempt.error && (
            <div className="qt-text-xs qt-text-secondary break-words">{attempt.error}</div>
          )}
          {failure?.kind === 'refused' && (
            <div className="qt-text-xs qt-text-secondary">
              The Concierge keeps his own record of the refusal.
            </div>
          )}
          {failure && failure.profilesTried > 1 && (
            <div className="qt-text-xs qt-text-secondary">
              {failure.profilesTried} image profiles were tried.
            </div>
          )}
        </div>
      )}

      {attempt.images && attempt.images.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {attempt.images.map((image) => {
            const isChosen = selected.has(image.id)
            return (
              <div key={image.id} className="relative group">
                <button
                  type="button"
                  className="block w-full"
                  onClick={() => onView(image)}
                  aria-label="View picture"
                >
                  <img
                    src={image.filepath}
                    alt={image.revisedPrompt || image.generationRevisedPrompt || attempt.prompt}
                    className={`w-full aspect-square object-cover rounded border ${isChosen ? 'qt-border-primary border-2' : 'qt-border-default'}`}
                  />
                </button>
                {selectable && (
                  <label className="absolute top-1 left-1 flex items-center gap-1 rounded px-1.5 py-0.5 qt-bg-overlay-medium qt-text-overlay qt-text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      className="qt-checkbox"
                      checked={isChosen}
                      onChange={() => onToggleSelected(image.id)}
                      aria-label="Keep this picture"
                    />
                    Keep
                  </label>
                )}
                {onDownload && (
                  <button
                    type="button"
                    onClick={() => onDownload(image)}
                    className="absolute top-1 right-1 p-1.5 qt-bg-overlay-btn rounded-full opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    title="Download"
                    aria-label="Download picture"
                  >
                    <Icon name="download" className="w-4 h-4 qt-text-overlay" />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </li>
  )
}

export function GenerationAttemptLog({ attempts, emptyMessage, ...rest }: GenerationAttemptLogProps) {
  if (attempts.length === 0) {
    return (
      <div className="qt-card p-6 text-center qt-text-secondary">
        <Icon name="image" className="w-12 h-12 mx-auto mb-3 opacity-50" />
        <p className="qt-text-small">{emptyMessage}</p>
      </div>
    )
  }
  return (
    <ol className="space-y-3" aria-label="Attempts">
      {attempts.map((attempt) => (
        <AttemptEntry key={attempt.id} attempt={attempt} {...rest} />
      ))}
    </ol>
  )
}
