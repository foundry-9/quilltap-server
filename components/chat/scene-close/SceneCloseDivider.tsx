'use client'

/**
 * The divider a scene close leaves in the transcript. Pressing it opens the
 * close's record: the title, the date, every item with its witnesses and
 * scopes, where items were filed, and **Remove** when it is the latest close.
 *
 * @module components/chat/scene-close/SceneCloseDivider
 */

import { useState } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'
import { Icon } from '@/components/ui/icon'
import { showConfirmation } from '@/lib/alert'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { apiErrorMessage } from '@/lib/query/fetcher'
import type { SceneCloseView } from '@/lib/hooks/use-scene-closes'

interface SceneCloseDividerProps {
  close: SceneCloseView
  /** Names for the witness lists, by character id. */
  characterNames?: ReadonlyMap<string, string>
  onRemove: (close: SceneCloseView) => Promise<void>
}

function when(iso: string): string {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso
}

export function SceneCloseDivider({ close, characterNames, onRemove }: SceneCloseDividerProps) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const label = close.kind === 'dismissed'
    ? `Dismissed${close.title ? `: ${close.title}` : ''}`
    : `Scene closed${close.title ? `: ${close.title}` : ''}`

  const remove = async () => {
    const memories = close.kind === 'filed'
      ? ' The memories it gave its witnesses are retired; anything it filed to a history stays.'
      : ''
    const ok = await showConfirmation({
      body: `Remove this close?${memories}`,
      confirmLabel: 'Remove close',
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await onRemove(close)
      showSuccessToast('The close is struck from the ledger.')
      setOpen(false)
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'The close could not be removed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="flex items-center gap-2 my-3 px-4" role="separator" aria-label={label}>
        <div className="flex-1 border-t qt-border" />
        <button
          type="button"
          className="qt-button qt-button-ghost qt-text-small inline-flex items-center gap-1"
          onClick={() => setOpen(true)}
        >
          <Icon name="book" className="w-4 h-4" />
          {label}
        </button>
        <div className="flex-1 border-t qt-border" />
      </div>
      <BaseModal
        isOpen={open}
        onClose={() => setOpen(false)}
        title={close.title || (close.kind === 'dismissed' ? 'A dismissed stretch' : 'A closed scene')}
        subtitle={`Closed through a message of ${when(close.throughAt)}`}
        busy={busy}
        dirty={false}
        footer={
          <div className="flex justify-between w-full">
            {close.removable ? (
              <button type="button" className="qt-button qt-button-secondary hover:qt-text-destructive" onClick={remove} disabled={busy}>
                Remove
              </button>
            ) : <span />}
            <button type="button" className="qt-button qt-button-primary" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
        }
      >
        {close.kind === 'dismissed' ? (
          <p className="qt-text-small">Nothing in this stretch was filed anywhere, and the daily sweeps pass over it.</p>
        ) : (
          <div className="space-y-3">
            {close.record.length === 0 && <p className="qt-text-small">The close filed no items.</p>}
            <ul className="space-y-2">
              {close.record.map((item, i) => (
                <li key={i} className="qt-card p-3">
                  <div className="qt-label">{item.lead}{item.timePhrase ? ` (${item.timePhrase})` : ''}</div>
                  <p className="qt-text-small">{item.text}</p>
                  <p className="qt-text-small qt-text-secondary">
                    Witnesses: {item.witnessCharacterIds.map(id => characterNames?.get(id) ?? 'someone').join(', ') || 'none'}
                    {' · '}
                    {item.scopes.length === 0 ? 'witnesses only' : `also filed to ${item.scopes.length} ${item.scopes.length === 1 ? 'history' : 'histories'}`}
                  </p>
                  {item.worldChange && <p className="qt-text-small qt-text-secondary">World change: {item.worldChange}</p>}
                </li>
              ))}
            </ul>
            {close.filings.length > 0 && (
              <div>
                <div className="qt-label">Filed</div>
                <ul className="qt-text-small">
                  {close.filings.map((f, i) => (
                    <li key={i}>{f.kind === 'entry' ? `${f.path ?? 'an entry'} (${f.itemCount} ${f.itemCount === 1 ? 'item' : 'items'})` : 'standing facts amended'}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </BaseModal>
    </>
  )
}
