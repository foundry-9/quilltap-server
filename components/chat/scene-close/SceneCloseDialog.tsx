'use client'

/**
 * The close dialog: closing a stretch of a Salon chat by hand.
 *
 * 1. **Items.** The draft arrives slice by slice (with how many remain, and a
 *    Stop that keeps what was drafted and closes through the last slice). The
 *    title, then each item: its lead and text (editable), a chip per witness,
 *    a chip per scope on offer, a *world change* toggle with the fact's
 *    wording, and a delete button. The operator can add an item by hand.
 * 2. **Standing facts.** Only when a world change was given a wider scope:
 *    for each history that receives one, the proposed standing facts as a
 *    diff, editable. Confirming the close accepts them.
 * 3. **Confirm.** What will be written and where.
 *
 * @module components/chat/scene-close/SceneCloseDialog
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { BaseModal } from '@/components/ui/BaseModal'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/toast'
import type { SceneScope } from '@/lib/schemas/history.types'
import { StandingFactsDiff } from '@/components/history/StandingFactsDiff'

interface ScopeOnOffer {
  key: string
  label: string
  scope: SceneScope
  hasHistory: boolean
  refusal: string | null
}

interface DraftItem {
  lead: string
  text: string
  timePhrase: string | null
  firstMessageId: string | null
  lastMessageId: string | null
  witnessCharacterIds: string[]
  suggestedScopes: string[]
  worldChange: string | null
  worldChangeOn: boolean
  fromEstablishedFact: boolean
}

interface DraftSlice {
  title: string
  items: DraftItem[]
  nextAfterMessageId: string | null
  slicesRemaining: number
  stretchWitnessIds: string[]
  characters: Array<{ id: string; name: string }>
  scopes: ScopeOnOffer[]
  sweptLeads: string[]
}

interface EditableItem extends DraftItem {
  key: string
  scopeKeys: string[]
}

interface StandingProposal {
  scope: SceneScope
  label: string
  current: string
  proposed: string
  baseMtime: number | null
}

interface SceneCloseDialogProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  /** The message the stretch runs through. */
  throughMessageId: string | null
}

type Step = 'items' | 'standing' | 'confirm'

let itemSeq = 0
const nextKey = () => `item-${++itemSeq}`

function post<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return apiFetch<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  })
}

export function SceneCloseDialog({ isOpen, onClose, chatId, throughMessageId }: SceneCloseDialogProps) {
  const queryClient = useQueryClient()
  const [step, setStep] = useState<Step>('items')
  const [title, setTitle] = useState('')
  const [items, setItems] = useState<EditableItem[]>([])
  const [characters, setCharacters] = useState<Array<{ id: string; name: string }>>([])
  const [scopes, setScopes] = useState<ScopeOnOffer[]>([])
  const [stretchWitnessIds, setStretchWitnessIds] = useState<string[]>([])
  const [sweptLeads, setSweptLeads] = useState<string[]>([])
  const [drafting, setDrafting] = useState(false)
  const [slicesRemaining, setSlicesRemaining] = useState(0)
  const [draftError, setDraftError] = useState<string | null>(null)
  /** The message the close will run through: the chosen one, or the last drafted when stopped. */
  const [closeThrough, setCloseThrough] = useState<string | null>(throughMessageId)
  const [proposals, setProposals] = useState<StandingProposal[]>([])
  const [proposing, setProposing] = useState(false)
  const [busy, setBusy] = useState(false)
  const stopRef = useRef(false)
  const lastDraftedRef = useRef<string | null>(null)
  /** Where a failed draft left off, so Try again picks up there. */
  const resumeAfterRef = useRef<string | null>(null)
  /**
   * The drafting run that may still touch the dialog. Closing the dialog, or
   * starting a new run, moves it on and aborts the old run's request, so a
   * run left behind neither asks for more slices nor writes into a reopened
   * dialog (its items, its drafting flag, its close-through).
   */
  const draftRunRef = useRef(0)
  const draftAbortRef = useRef<AbortController | null>(null)

  const abandonDrafting = useCallback(() => {
    draftRunRef.current++
    draftAbortRef.current?.abort()
    draftAbortRef.current = null
  }, [])

  const characterName = useMemo(() => new Map(characters.map(c => [c.id, c.name])), [characters])

  const draftAll = useCallback(async (resumeAfter: string | null = null) => {
    if (!throughMessageId) return
    abandonDrafting()
    const run = draftRunRef.current
    const controller = new AbortController()
    draftAbortRef.current = controller
    const current = () => draftRunRef.current === run
    stopRef.current = false
    setDrafting(true)
    setDraftError(null)
    setCloseThrough(throughMessageId)
    let after: string | null = resumeAfter
    try {
      for (;;) {
        const slice: DraftSlice = await post<DraftSlice>(
          `/api/v1/chats/${chatId}?action=scene-close-draft`,
          { throughMessageId, afterMessageId: after },
          controller.signal,
        )
        if (!current()) return
        setCharacters(slice.characters)
        setScopes(slice.scopes)
        setStretchWitnessIds(slice.stretchWitnessIds)
        setSweptLeads(slice.sweptLeads)
        setTitle(prev => prev || slice.title)
        setItems(prev => [...prev, ...slice.items.map(it => ({ ...it, key: nextKey(), scopeKeys: [] as string[] }))])
        setSlicesRemaining(slice.slicesRemaining)
        if (!slice.nextAfterMessageId) {
          lastDraftedRef.current = throughMessageId
          break
        }
        after = slice.nextAfterMessageId
        lastDraftedRef.current = after
        if (stopRef.current) {
          setCloseThrough(after)
          showInfoToast('Drafting stopped. The close will run through the last part drafted.')
          break
        }
      }
    } catch (err) {
      if (!current()) return
      setDraftError(apiErrorMessage(err, 'The draft could not be made'))
      resumeAfterRef.current = after
      if (after) setCloseThrough(after)
    } finally {
      if (current()) {
        setDrafting(false)
        draftAbortRef.current = null
      }
    }
  }, [chatId, throughMessageId, abandonDrafting])

  const startedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!isOpen) {
      // A run still drafting for the closed dialog stops here.
      // (Its drafting flag is left for the next run to set.)
      if (startedFor.current !== null) abandonDrafting()
      startedFor.current = null
      return
    }
    // One draft per opening (a strict-mode double effect must not draft twice).
    if (startedFor.current === throughMessageId) return
    startedFor.current = throughMessageId
    setStep('items')
    setTitle('')
    setItems([])
    setProposals([])
    setCloseThrough(throughMessageId)
    void draftAll()
  }, [isOpen, throughMessageId, draftAll, abandonDrafting])

  // Unmounting abandons a run too. Forgetting the opening lets a strict-mode
  // remount draft again rather than wait on the run it just abandoned.
  useEffect(() => () => {
    abandonDrafting()
    startedFor.current = null
  }, [abandonDrafting])

  const dirty = items.length > 0 || title.length > 0

  const update = (key: string, patch: Partial<EditableItem>) =>
    setItems(prev => prev.map(it => (it.key === key ? { ...it, ...patch } : it)))

  const toggle = (list: string[], value: string) =>
    list.includes(value) ? list.filter(v => v !== value) : [...list, value]

  const addItem = () => setItems(prev => [...prev, {
    key: nextKey(),
    lead: '',
    text: '',
    timePhrase: null,
    firstMessageId: null,
    lastMessageId: null,
    witnessCharacterIds: [...stretchWitnessIds],
    suggestedScopes: [],
    worldChange: null,
    worldChangeOn: false,
    fromEstablishedFact: false,
    scopeKeys: [],
  }])

  const scopeByKey = useMemo(() => new Map(scopes.map(s => [s.key, s])), [scopes])

  const recordItems = () => items
    .filter(it => it.lead.trim() && it.text.trim())
    .map(it => ({
      lead: it.lead.trim(),
      text: it.text.trim(),
      timePhrase: it.timePhrase,
      firstMessageId: it.firstMessageId,
      lastMessageId: it.lastMessageId,
      witnessCharacterIds: it.witnessCharacterIds,
      scopes: it.scopeKeys.map(k => scopeByKey.get(k)?.scope).filter((s): s is SceneScope => !!s),
      worldChange: it.worldChangeOn && it.worldChange?.trim() ? it.worldChange.trim() : null,
    }))

  const needsStanding = items.some(it => it.worldChangeOn && it.worldChange?.trim() && it.scopeKeys.length > 0)

  const toStanding = async () => {
    setStep('standing')
    setProposing(true)
    try {
      const result = await post<{ proposals: StandingProposal[] }>(`/api/v1/chats/${chatId}?action=scene-close-standing`, { items: recordItems() })
      setProposals(result.proposals)
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'The standing facts could not be proposed'))
    } finally {
      setProposing(false)
    }
  }

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.chats.sceneClosesAll })
    void queryClient.invalidateQueries({ queryKey: queryKeys.histories.all })
  }

  const confirm = async () => {
    if (!closeThrough) return
    setBusy(true)
    try {
      const result = await post<{ memoryNote: string | null; entries: unknown[]; standingConflicts: string[] }>(`/api/v1/chats/${chatId}?action=scene-close`, {
        throughMessageId: closeThrough,
        title: title.trim(),
        items: recordItems(),
        standing: proposals.map(p => ({ scope: p.scope, text: p.proposed, baseMtime: p.baseMtime })),
      })
      invalidate()
      showSuccessToast('The scene is closed and the ledger squared.')
      if (result.memoryNote) showInfoToast(result.memoryNote)
      if (result.standingConflicts.length > 0) {
        showErrorToast('Some standing facts changed meanwhile and were not written; review them on the history card.')
      }
      onClose()
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'The scene could not be closed'))
    } finally {
      setBusy(false)
    }
  }

  const dismiss = async () => {
    if (!closeThrough) return
    setBusy(true)
    try {
      await post(`/api/v1/chats/${chatId}?action=scene-close`, { throughMessageId: closeThrough, title: title.trim(), dismiss: true, items: [] })
      invalidate()
      showSuccessToast('The stretch is dismissed; nothing from it will be filed.')
      onClose()
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'The stretch could not be dismissed'))
    } finally {
      setBusy(false)
    }
  }

  const summary = useMemo(() => {
    const wider = new Map<string, number>()
    for (const it of items) for (const k of it.scopeKeys) wider.set(k, (wider.get(k) ?? 0) + 1)
    return { count: items.filter(i => i.lead.trim() && i.text.trim()).length, wider }
  }, [items])

  const footer = (
    <div className="flex flex-wrap justify-between gap-2 w-full">
      <button type="button" className="qt-button qt-button-secondary" disabled={busy || drafting || !closeThrough} onClick={dismiss}>
        Dismiss the stretch
      </button>
      <div className="flex gap-2">
        {step !== 'items' && (
          <button type="button" className="qt-button qt-button-secondary" disabled={busy} onClick={() => setStep('items')}>
            Back
          </button>
        )}
        {step === 'items' && (
          <button
            type="button"
            className="qt-button qt-button-primary"
            disabled={drafting || busy}
            onClick={() => (needsStanding ? void toStanding() : setStep('confirm'))}
          >
            {needsStanding ? 'Next: standing facts' : 'Next: confirm'}
          </button>
        )}
        {step === 'standing' && (
          <button type="button" className="qt-button qt-button-primary" disabled={proposing || busy} onClick={() => setStep('confirm')}>
            Next: confirm
          </button>
        )}
        {step === 'confirm' && (
          <button type="button" className="qt-button qt-button-primary" disabled={busy || !closeThrough} onClick={confirm}>
            Close the scene
          </button>
        )}
      </div>
    </div>
  )

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Close the scene"
      subtitle={step === 'items' ? 'What happened, and who is to know of it' : step === 'standing' ? 'The standing facts, amended' : 'One last look before the ink dries'}
      maxWidth="3xl"
      busy={busy}
      dirty={dirty}
      footer={footer}
    >
      {step === 'items' && (
        <div className="space-y-4">
          <div>
            <label htmlFor="scene-close-title" className="qt-label block">Title</label>
            <input
              id="scene-close-title"
              className="qt-input w-full"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="A few words for the divider"
            />
            <p className="qt-text-small qt-text-secondary">Shown to everyone in the chat: draw it only from what the whole room heard.</p>
          </div>

          {drafting && (
            <div className="flex items-center gap-3 qt-text-small">
              <span>The record-keeper is reading{slicesRemaining > 0 ? ` (${slicesRemaining} more ${slicesRemaining === 1 ? 'part' : 'parts'} to go)` : ''}…</span>
              <button type="button" className="qt-button qt-button-secondary" onClick={() => { stopRef.current = true }}>
                Stop
              </button>
            </div>
          )}
          {draftError && !drafting && (
            <div className="flex items-center gap-3 qt-text-small">
              <p className="qt-text-destructive">{draftError}</p>
              <button type="button" className="qt-button qt-button-secondary" onClick={() => void draftAll(resumeAfterRef.current)}>
                Try again
              </button>
            </div>
          )}
          {sweptLeads.length > 0 && (
            <div className="qt-card p-3 qt-text-small">
              A daily sweep has already filed from part of this stretch: {sweptLeads.join(' · ')}. Take care not to file them twice.
            </div>
          )}

          {items.length === 0 && !drafting && (
            <p className="qt-text-small qt-text-secondary">No items. Add one by hand, or dismiss the stretch.</p>
          )}

          <ul className="space-y-3">
            {items.map(item => (
              <li key={item.key} className="qt-card p-3 space-y-2">
                <div className="flex gap-2">
                  <input
                    aria-label="Lead"
                    className="qt-input flex-1 font-semibold"
                    value={item.lead}
                    onChange={e => update(item.key, { lead: e.target.value })}
                  />
                  <button
                    type="button"
                    className="qt-button qt-button-ghost hover:qt-text-destructive"
                    aria-label="Remove item"
                    onClick={() => setItems(prev => prev.filter(it => it.key !== item.key))}
                  >
                    Remove
                  </button>
                </div>
                <textarea
                  aria-label="Item text"
                  className="qt-textarea w-full"
                  rows={3}
                  value={item.text}
                  onChange={e => update(item.key, { text: e.target.value })}
                />
                <div className="flex flex-wrap gap-1 items-center" role="group" aria-label="Witnesses">
                  <span className="qt-text-small qt-text-secondary mr-1">Witnesses:</span>
                  {characters.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={item.witnessCharacterIds.includes(c.id)}
                      className={`qt-badge ${item.witnessCharacterIds.includes(c.id) ? 'qt-badge-primary' : 'qt-badge-outline'}`}
                      onClick={() => update(item.key, { witnessCharacterIds: toggle(item.witnessCharacterIds, c.id) })}
                    >
                      {c.name}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1 items-center" role="group" aria-label="Also file to">
                  <span className="qt-text-small qt-text-secondary mr-1">Also file to:</span>
                  {scopes.map(s => (
                    <button
                      key={s.key}
                      type="button"
                      disabled={!!s.refusal}
                      title={s.refusal ?? (s.hasHistory ? undefined : 'Starts a history for it, with the daily sweep off')}
                      aria-pressed={item.scopeKeys.includes(s.key)}
                      className={`qt-badge ${item.scopeKeys.includes(s.key) ? 'qt-badge-primary' : 'qt-badge-outline'}`}
                      onClick={() => update(item.key, { scopeKeys: toggle(item.scopeKeys, s.key) })}
                    >
                      {s.label}{item.suggestedScopes.includes(s.key) ? ' (suggested)' : ''}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1 qt-text-small">
                    <input
                      type="checkbox"
                      className="qt-checkbox"
                      checked={item.worldChangeOn}
                      onChange={e => update(item.key, { worldChangeOn: e.target.checked, worldChange: item.worldChange ?? '' })}
                    />
                    World change
                  </label>
                  {item.worldChangeOn && (
                    <input
                      aria-label="The fact that is now true"
                      className="qt-input flex-1"
                      value={item.worldChange ?? ''}
                      placeholder="What is now true, in one sentence"
                      onChange={e => update(item.key, { worldChange: e.target.value })}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="qt-button qt-button-secondary" onClick={addItem} disabled={drafting}>
            Add an item
          </button>
        </div>
      )}

      {step === 'standing' && (
        <div className="space-y-4">
          {proposing && <p className="qt-text-small">Drafting the amended standing facts…</p>}
          {!proposing && proposals.length === 0 && (
            <p className="qt-text-small qt-text-secondary">No change to any standing facts could be proposed.</p>
          )}
          {proposals.map((p, i) => (
            <div key={i} className="qt-card p-3 space-y-2">
              <div className="qt-label">{p.label}</div>
              <StandingFactsDiff
                current={p.current}
                proposed={p.proposed}
                label={`Standing facts for ${p.label}`}
                onProposedChange={text => setProposals(prev => prev.map((q, j) => (j === i ? { ...q, proposed: text } : q)))}
              />
            </div>
          ))}
        </div>
      )}

      {step === 'confirm' && (
        <div className="space-y-2 qt-text-small">
          <p>
            {summary.count === 0
              ? 'No items will be filed; the stretch is closed with nothing in it.'
              : `${summary.count} ${summary.count === 1 ? 'item goes' : 'items go'} to the memories of ${summary.count === 1 ? 'its' : 'their'} witnesses.`}
          </p>
          {[...summary.wider.entries()].map(([key, count]) => (
            <p key={key}>{count} {count === 1 ? 'item is' : 'items are'} filed to {scopeByKey.get(key)?.label ?? key}{scopeByKey.get(key)?.hasHistory ? '' : ' (a history is started for it, with the daily sweep off)'}.</p>
          ))}
          {proposals.length > 0 && <p>The standing facts of {proposals.map(p => p.label).join(', ')} are amended as shown.</p>}
          {closeThrough !== throughMessageId && <p>Drafting was stopped, so the close runs only through the last part drafted.</p>}
        </div>
      )}
    </BaseModal>
  )
}
