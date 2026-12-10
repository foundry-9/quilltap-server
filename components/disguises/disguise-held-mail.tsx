'use client'

/**
 * The letters waiting for a disguise nobody is wearing (D48, D70). They are
 * delivered to the wearer's own inbox when someone puts the disguise on, or
 * at a wearer's next mail check; until then the operator may read them here
 * and discard one or all.
 *
 * @module components/disguises/disguise-held-mail
 */

import { useState } from 'react'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { showConfirmation } from '@/lib/alert'
import type { DisguiseContainer } from '@/lib/disguises/container'
import { useDiscardHeldMail, useDisguiseHeldMail, type HeldLetter } from '@/lib/hooks/use-disguises'
import { describeDisguiseRefusal } from './hooks/useDisguiseActions'

export interface DisguiseHeldMailProps {
  container: DisguiseContainer
  disguiseId: string
  disguiseName: string
}

function sentLabel(sentAt: string): string {
  const date = new Date(sentAt)
  return Number.isNaN(date.getTime()) ? sentAt : date.toLocaleString()
}

export function DisguiseHeldMail({ container, disguiseId, disguiseName }: DisguiseHeldMailProps) {
  const { letters, loading } = useDisguiseHeldMail(container, disguiseId)
  const { discard, pending } = useDiscardHeldMail(container, disguiseId)
  const [open, setOpen] = useState<string | null>(null)
  const headingId = `disguise-held-mail-${disguiseId}`

  const run = async (ids: string[] | 'all', body: string) => {
    const confirmed = await showConfirmation({
      body,
      confirmLabel: ids === 'all' ? 'Discard all letters' : 'Discard letter',
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await discard(ids)
      showSuccessToast(ids === 'all' ? 'The post-bag is emptied into the grate' : 'The letter is consigned to the grate')
    } catch (error) {
      showErrorToast(describeDisguiseRefusal(error, 'The letters would not be discarded'))
    }
  }

  const discardOne = (letter: HeldLetter) =>
    void run([letter.id], `Discard the letter from ${letter.fromName}? It will never reach ${disguiseName}, nor anyone wearing the part.`)
  const discardAll = () =>
    void run('all', `Discard all ${letters.length} letters waiting for ${disguiseName}? None of them can be recovered.`)

  return (
    <section className="space-y-2 border-t qt-border-default pt-3" aria-labelledby={headingId} data-testid="disguise-held-mail">
      <div className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm qt-text">Letters waiting</h3>
        {letters.length > 1 && (
          <button type="button" className="qt-button-ghost qt-button-sm qt-text-destructive" disabled={pending} onClick={discardAll}>
            Discard all
          </button>
        )}
      </div>
      {loading ? (
        <p className="qt-text-xs qt-text-secondary">Sorting the post…</p>
      ) : letters.length === 0 ? (
        <p className="qt-text-xs qt-text-secondary">
          No letters are waiting. Post addressed to {disguiseName} while nobody wears the part is kept here until someone
          does.
        </p>
      ) : (
        <>
          <p className="qt-text-xs qt-text-secondary">
            {letters.length === 1 ? 'One letter is' : `${letters.length} letters are`} waiting. They go to the wearer&rsquo;s
            own inbox when someone next puts this disguise on.
          </p>
          <ul className="space-y-1">
            {letters.map((letter) => {
              const expanded = open === letter.id
              return (
                <li key={letter.id} className="qt-card py-2 px-3 space-y-1">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="flex-1 min-w-0 text-left text-sm qt-text truncate"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : letter.id)}
                    >
                      From {letter.fromName} <span className="qt-text-xs qt-text-secondary">· {sentLabel(letter.sentAt)}</span>
                    </button>
                    <button
                      type="button"
                      className="qt-button-ghost qt-button-sm qt-text-destructive"
                      disabled={pending}
                      aria-label={`Discard the letter from ${letter.fromName}`}
                      onClick={() => discardOne(letter)}
                    >
                      Discard
                    </button>
                  </div>
                  {expanded && <p className="qt-text-xs qt-text whitespace-pre-wrap">{letter.body}</p>}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}
