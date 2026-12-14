'use client'

/**
 * History Card
 *
 * A project's or a group's running history: whether the daily sweep is on,
 * when it last ran, **Sweep now**, how far back it reads, a group's project
 * narrowing, and the filings that want the operator's attention — unreviewed
 * entries (open, mark reviewed, delete, or clear one that is gone) and a
 * pending standing-facts proposal (its diff, editable, accept or discard).
 *
 * @module components/history/HistoryCard
 */

import { useState } from 'react'
import { CollapsibleCard } from '@/components/ui/CollapsibleCard'
import { Icon } from '@/components/ui/icon'
import { useWorkspaceOptional } from '@/components/providers/workspace-provider'
import { useProjectsQuery } from '@/lib/hooks/use-projects'
import { useOwnerHistory, type HistoryOwnerKind } from '@/lib/hooks/use-history'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { showConfirmation } from '@/lib/alert'
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/toast'
import { standaloneDocKey, type DocumentStandaloneTabPayload } from '@/lib/workspace/types'
import type { HistoryFilingView } from '@/lib/history/view-types'
import { StandingFactsDiff } from './StandingFactsDiff'

interface HistoryCardProps {
  ownerKind: HistoryOwnerKind
  ownerId: string
  ownerName: string
  expanded: boolean
  onToggle: () => void
  className?: string
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return 'never'
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso
}

function dateInputValue(iso: string | null | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : ''
}

export function HistoryCard({ ownerKind, ownerId, ownerName, expanded, onToggle, className }: HistoryCardProps) {
  const { data, isLoading, error, update, sweepNow, filing } = useOwnerHistory(ownerKind, ownerId)
  const ws = useWorkspaceOptional()
  const history = data?.history ?? null
  const pending = data?.filings.find(f => f.kind === 'standing-proposal' && f.status === 'pending') ?? null
  const entries = data?.filings.filter(f => f.kind === 'entry') ?? []
  const attention = entries.length + (pending ? 1 : 0)

  // Drafts are keyed by what they were started from, so a new saved value
  // (another sweep, another proposal) replaces a stale draft without an effect.
  const savedSweepFrom = dateInputValue(history?.sweepFrom)
  const [sweepFromDraft, setSweepFromDraft] = useState<{ from: string; value: string } | null>(null)
  const sweepFrom = sweepFromDraft && sweepFromDraft.from === savedSweepFrom ? sweepFromDraft.value : savedSweepFrom
  const setSweepFrom = (value: string) => setSweepFromDraft({ from: savedSweepFrom, value })

  const proposalKey = pending ? `${pending.id}:${pending.proposedText ?? ''}` : ''
  const [proposalDraft, setProposalDraft] = useState<{ key: string; value: string } | null>(null)
  const proposalText = proposalDraft && proposalDraft.key === proposalKey ? proposalDraft.value : (pending?.proposedText ?? '')
  const setProposalText = (value: string) => setProposalDraft({ key: proposalKey, value })

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (err) {
      showErrorToast(apiErrorMessage(err, `${label} could not be done`))
    }
  }

  const openEntry = (f: HistoryFilingView) => {
    if (!f.mountPointId || !f.path) return
    if (!ws) {
      showInfoToast(`The entry is at ${f.path} in the ${data?.storeName ?? 'owner'}'s store.`)
      return
    }
    const payload: DocumentStandaloneTabPayload = {
      docKey: standaloneDocKey('document_store', f.mountPointId, f.path),
      scope: 'document_store',
      mountPoint: f.mountPointId,
      filePath: f.path,
      displayTitle: f.path.split('/').pop() ?? f.path,
    }
    ws.openTab('document-standalone', payload)
  }

  const deleteEntry = async (f: HistoryFilingView) => {
    const ok = await showConfirmation({
      body: `Delete the entry ${f.path ?? ''}? The document goes from the store; characters will no longer recall it.`,
      confirmLabel: 'Delete entry',
      tone: 'danger',
    })
    if (!ok) return
    await run('Deleting the entry', () => filing.mutateAsync({ filingId: f.id, op: 'delete' }))
  }

  const accept = async () => {
    if (!pending) return
    await run('Accepting the standing facts', async () => {
      const result = await filing.mutateAsync({ filingId: pending.id, op: 'accept', text: proposalText })
      if (result.outcome === 'reproposed') {
        showInfoToast('The standing facts were edited meanwhile; a fresh proposal awaits your eye.')
      } else {
        showSuccessToast('The standing facts are amended.')
      }
    })
  }

  const discard = async () => {
    if (!pending) return
    const ok = await showConfirmation({
      body: 'Discard this proposed change to the standing facts? The facts stay in their entries.',
      confirmLabel: 'Discard proposal',
      tone: 'danger',
    })
    if (!ok) return
    await run('Discarding the proposal', () => filing.mutateAsync({ filingId: pending.id, op: 'discard' }))
  }

  const ownerWord = ownerKind === 'project' ? 'project' : 'group'

  return (
    <CollapsibleCard
      icon={<Icon name="book" className="w-5 h-5 qt-text-primary" />}
      title={attention > 0 ? `History (${attention} awaiting)` : 'History'}
      description={`A running chronicle of what has come to pass in this ${ownerWord}’s conversations`}
      isOpen={expanded}
      onOpenChange={() => onToggle()}
      helpSlug="histories"
      className={className}
    >
      {isLoading && <p className="qt-text-small qt-text-secondary">Leafing through the ledgers…</p>}
      {error && <p className="qt-text-small qt-text-destructive">{apiErrorMessage(error, 'The history could not be read.')}</p>}

      {data && !history && (
        <div className="space-y-3">
          <p className="qt-text-small">
            {ownerName} keeps no history as yet. Once a day, a discreet record-keeper reads what is new in its
            conversations and files what your rubric calls significant.
          </p>
          <button
            type="button"
            className="qt-button qt-button-primary"
            disabled={update.isPending}
            onClick={() => run('Starting the history', () => update.mutateAsync({ start: true, sweepEnabled: true }))}
          >
            Keep a history
          </button>
        </div>
      )}

      {data && history && (
        <div className="space-y-4">
          {data.storeRefusal && (
            <p className="qt-text-small qt-text-warning">The store cannot take a write: {data.storeRefusal}</p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 qt-text-small">
              <input
                type="checkbox"
                className="qt-checkbox"
                checked={history.sweepEnabled}
                disabled={update.isPending}
                onChange={e => run('Changing the sweep', () => update.mutateAsync({ sweepEnabled: e.target.checked }))}
              />
              Sweep daily
            </label>
            <span className="qt-text-small qt-text-secondary">Last swept: {formatWhen(history.lastSweptAt)}</span>
            <button
              type="button"
              className="qt-button qt-button-secondary"
              disabled={sweepNow.isPending || data.sweepInFlight}
              onClick={() => run('Sweeping', async () => {
                const result = await sweepNow.mutateAsync()
                if (result.queued) showInfoToast('The record-keeper is at work; the entry will appear here when filed.')
                else showInfoToast(result.reason ?? 'A sweep is already under way.')
              })}
            >
              {data.sweepInFlight ? 'Sweeping…' : 'Sweep now'}
            </button>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <label className="qt-text-small" htmlFor={`history-sweep-from-${ownerId}`}>
              Sweep from
            </label>
            <input
              id={`history-sweep-from-${ownerId}`}
              type="date"
              className="qt-input w-auto"
              value={sweepFrom}
              onChange={e => setSweepFrom(e.target.value)}
            />
            <button
              type="button"
              className="qt-button qt-button-secondary"
              disabled={!sweepFrom || sweepFrom === dateInputValue(history.sweepFrom) || update.isPending}
              onClick={() => run('Moving the start date', () => update.mutateAsync({ sweepFrom }))}
            >
              Sweep from this date
            </button>
          </div>

          {ownerKind === 'group' && (
            <GroupProjectNarrowing
              selected={history.sourceProjectIds}
              disabled={update.isPending}
              onChange={ids => run('Changing the projects read', () => update.mutateAsync({ sourceProjectIds: ids }))}
            />
          )}

          <p className="qt-text-small qt-text-secondary">
            The rubric is <code>Knowledge/History/instructions.md</code> and the standing facts are{' '}
            <code>Knowledge/History/standing.md</code> in {data.storeName ?? 'the owner'}’s store; edit them in the Scriptorium.
            Standing facts: {data.standingWords} of {data.standingCapWords} words.
          </p>
          {data.standingWords > data.standingCapWords && (
            <p className="qt-text-small qt-text-warning">
              The standing facts run past their cap; every character in scope carries them in every prompt.
            </p>
          )}

          {pending && (
            <div className="qt-card p-3 space-y-2">
              <div className="qt-label">A proposed change to the standing facts</div>
              <p className="qt-text-small qt-text-secondary">From: {pending.facts.join(' · ')}</p>
              <StandingFactsDiff
                current={data.standingText}
                proposed={proposalText}
                onProposedChange={setProposalText}
                label="Proposed standing facts"
                capWords={data.standingCapWords}
              />
              <div className="flex gap-2">
                <button type="button" className="qt-button qt-button-primary" disabled={filing.isPending} onClick={accept}>
                  Accept
                </button>
                <button type="button" className="qt-button qt-button-secondary" disabled={filing.isPending} onClick={discard}>
                  Discard
                </button>
              </div>
            </div>
          )}

          {entries.length === 0 && !pending && (
            <p className="qt-text-small qt-text-secondary">Nothing awaits your review.</p>
          )}
          {entries.length > 0 && (
            <ul className="space-y-2">
              {entries.map(f => (
                <li key={f.id} className="qt-card p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="qt-label truncate">
                        {f.path?.split('/').pop() ?? 'Entry'} · {f.itemCount} {f.itemCount === 1 ? 'item' : 'items'}
                        {f.origin === 'close' ? ' · from a closed scene' : ''}
                      </div>
                      <div className="qt-text-small qt-text-secondary truncate">{f.leads.join(' · ')}</div>
                      {!f.documentPresent && (
                        <div className="qt-text-small qt-text-warning">The document is gone from the store.</div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      {f.documentPresent ? (
                        <>
                          <button type="button" className="qt-button qt-button-secondary" onClick={() => openEntry(f)}>
                            Open
                          </button>
                          <button
                            type="button"
                            className="qt-button qt-button-secondary"
                            disabled={filing.isPending}
                            onClick={() => run('Marking reviewed', () => filing.mutateAsync({ filingId: f.id, op: 'mark-reviewed' }))}
                          >
                            Mark reviewed
                          </button>
                          <button
                            type="button"
                            className="qt-button qt-button-secondary hover:qt-text-destructive"
                            disabled={filing.isPending}
                            onClick={() => deleteEntry(f)}
                          >
                            Delete
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="qt-button qt-button-secondary"
                          disabled={filing.isPending}
                          onClick={() => run('Clearing the entry', () => filing.mutateAsync({ filingId: f.id, op: 'clear' }))}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </CollapsibleCard>
  )
}

/** A group's history reads every chat a member takes part in, or only the chats of the chosen projects. */
function GroupProjectNarrowing({
  selected,
  disabled,
  onChange,
}: {
  selected: readonly string[]
  disabled: boolean
  onChange: (ids: string[]) => void
}) {
  const { data: projects } = useProjectsQuery<{ id: string; name: string }>()
  const list = projects ?? []
  const chosen = new Set(selected)
  if (list.length === 0) return null
  return (
    <fieldset className="space-y-1">
      <legend className="qt-text-small">
        Read chats from {chosen.size === 0 ? 'every project (and none)' : 'only these projects'}:
      </legend>
      <div className="flex flex-wrap gap-3">
        {list.map(p => (
          <label key={p.id} className="flex items-center gap-1 qt-text-small">
            <input
              type="checkbox"
              className="qt-checkbox"
              checked={chosen.has(p.id)}
              disabled={disabled}
              onChange={e => {
                const next = new Set(chosen)
                if (e.target.checked) next.add(p.id)
                else next.delete(p.id)
                onChange([...next])
              }}
            />
            {p.name}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
