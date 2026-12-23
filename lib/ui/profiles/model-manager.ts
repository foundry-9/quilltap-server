/**
 * What the model manager shows of a provider's own server: how often it is
 * asked, each status's word and badge, and a model's details. Pure; shared by
 * the React dialog (`ModelManagerModal.tsx`) and the Angular one (5.0 port).
 *
 * @module lib/ui/profiles/model-manager
 */

import type { ManagedModel, ManagedModelStatus, ModelServerState } from '@quilltap/plugin-sdk'
import { formatBytes } from '@/lib/utils/format-bytes'

/** How often the list is re-read while a model is arriving or loading. */
export const BUSY_POLL_MS = 1500
/** How often it is re-read otherwise, to notice changes made elsewhere. */
export const IDLE_POLL_MS = 15000
/**
 * How long the brisk re-reading goes on after an action. The server accepts
 * an unload or a delete at once and carries it out a moment later, so the
 * first re-read still shows the old status.
 */
export const SETTLE_MS = 10000

export const BUSY_STATUSES: readonly ManagedModelStatus[] = ['downloading', 'loading']

export const STATUS_LABELS: Record<ManagedModelStatus, string> = {
  downloading: 'Arriving',
  incomplete: 'Paused',
  unloaded: 'On the shelf',
  loading: 'Warming up',
  loaded: 'In memory',
  sleeping: 'Asleep',
  unknown: 'Unaccounted for',
}

export const STATUS_BADGES: Record<ManagedModelStatus, string> = {
  downloading: 'qt-badge-info',
  incomplete: 'qt-badge-warning',
  unloaded: 'qt-badge-secondary',
  loading: 'qt-badge-info',
  loaded: 'qt-badge-success',
  sleeping: 'qt-badge-secondary',
  unknown: 'qt-badge-secondary',
}

export type ServerStateResponse = ModelServerState & { provider: string }

export function downloadPercent(model: ManagedModel): number | null {
  if (!model.download || model.download.totalBytes <= 0) return null
  return Math.min(100, Math.floor((model.download.doneBytes / model.download.totalBytes) * 100))
}

export function modelDetails(model: ManagedModel): string {
  const parts: string[] = []
  if (model.contextLength) parts.push(`${model.contextLength.toLocaleString()} tokens of context`)
  if (model.sizeBytes) parts.push(formatBytes(model.sizeBytes))
  if (model.supportsImages) parts.push('reads images')
  return parts.join(' · ')
}
