/**
 * A chat's scene closes as the Salon draws them, and what the close dialog
 * edits and files.
 *
 * Client-safe.
 *
 * @module lib/ui/salon/scene-closes
 */

import type { ChatSceneClose, HistoryFiling, SceneScope } from '@/lib/schemas/history.types'

/** A close as the divider shows it. */
export interface SceneCloseView extends ChatSceneClose {
  filings: Array<{ historyId: string; path: string | null; kind: HistoryFiling['kind']; itemCount: number }>
  removable: boolean
}

/** The divider's words. */
export function sceneCloseLabel(close: Pick<SceneCloseView, 'kind' | 'title'>): string {
  return close.kind === 'dismissed'
    ? `Dismissed${close.title ? `: ${close.title}` : ''}`
    : `Scene closed${close.title ? `: ${close.title}` : ''}`
}

/** When a closed stretch ended. */
export function sceneCloseTime(iso: string): string {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso
}

/** Whether a message lies after the latest close, and so may be closed through. */
export function isClosableAfter(
  closes: readonly SceneCloseView[],
  message: { id: string; createdAt?: string | null },
): boolean {
  const latest = closes[closes.length - 1]
  if (!latest) return true
  if (message.id === latest.throughMessageId) return false
  const latestAt = Date.parse(latest.throughAt)
  const at = message.createdAt ? Date.parse(message.createdAt) : NaN
  return Number.isFinite(at) && Number.isFinite(latestAt) ? at > latestAt : false
}

/**
 * Where each close's divider goes: after the message it closed through, or
 * (when that message is not in the shown list) after the last shown message at
 * or before its time. Keyed by the message id the divider follows.
 */
export function closeDividersByMessage(
  closes: readonly SceneCloseView[],
  messages: ReadonlyArray<{ id: string; createdAt?: string | null }>,
): Map<string, SceneCloseView[]> {
  const out = new Map<string, SceneCloseView[]>()
  const ids = new Set(messages.map(m => m.id))
  for (const close of closes) {
    let anchor: string | null = ids.has(close.throughMessageId) ? close.throughMessageId : null
    if (!anchor) {
      const at = Date.parse(close.throughAt)
      for (const m of messages) {
        const ms = m.createdAt ? Date.parse(m.createdAt) : NaN
        if (Number.isFinite(ms) && ms <= at) anchor = m.id
      }
    }
    if (!anchor) continue
    out.set(anchor, [...(out.get(anchor) ?? []), close])
  }
  return out
}

// --- the close dialog

export interface ScopeOnOffer {
  key: string
  label: string
  scope: SceneScope
  hasHistory: boolean
  refusal: string | null
}

export interface DraftItem {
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

export interface DraftSlice {
  title: string
  items: DraftItem[]
  nextAfterMessageId: string | null
  slicesRemaining: number
  stretchWitnessIds: string[]
  characters: Array<{ id: string; name: string }>
  scopes: ScopeOnOffer[]
  sweptLeads: string[]
}

export interface EditableItem extends DraftItem {
  key: string
  scopeKeys: string[]
}

export interface StandingProposal {
  scope: SceneScope
  label: string
  current: string
  proposed: string
  baseMtime: number | null
}

/** A history for which nothing is proposed, because its standing facts, or Quilltap's record of it, could not be read. */
export interface UnreadStanding {
  scope: SceneScope
  label: string
  reason: string
}

/** A history that did not take what a close sent it. */
export interface UnfiledHistory {
  scope: SceneScope
  label: string
  reason: string
}

/** What a close could not do, as `scene-close` answers it and `scene-close-refile` answers it again (without `standingFailed`). */
export interface CloseLeftUndone {
  /** The histories whose entry was not filed, or not all of it. */
  failed: UnfiledHistory[]
  /** The daily sweeps were not told to pass over the stretch. */
  sweepsUntold: boolean
  /** The histories whose standing facts were not written. Trying again does not write them. */
  standingFailed: UnfiledHistory[]
}

/** The items as they are filed: only those with both a lead and a text. */
export function sceneRecordItems(items: readonly EditableItem[], scopeByKey: ReadonlyMap<string, ScopeOnOffer>) {
  return items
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
}
