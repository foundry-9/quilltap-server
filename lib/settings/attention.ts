/**
 * The Settings page's attention strip: which conditions are lit, what each
 * chip says and which card it opens. One chip per condition the page can
 * already know, in a fixed order:
 *
 *  1. a connection, image or embedding profile whose key is missing or whose
 *     provider plugin is absent;
 *  2. the Concierge off duty;
 *  3. memories awaiting an embedding backfill;
 *  4. a failed background task;
 *  5. a plugin that failed to load.
 *
 * React's strip (`components/settings/AttentionStrip.tsx`) and the Angular
 * app's read the same endpoints and call this (5.0 port). Pure and
 * client-safe.
 *
 * @module lib/settings/attention
 */

import { pluginProblemCount, type PluginsResponse } from '@/lib/query/entity-lists'
import type { ConciergeSettings } from '@/lib/schemas/settings.types'
import { getSettingsCard, type SettingsGroupId } from '@/lib/settings/registry'
import { settingsCardHref } from '@/lib/settings/hrefs'

/**
 * Whether the Concierge is on duty when its setting was never stored: the
 * schema's own default (`DEFAULT_CONCIERGE_SETTINGS.enabled`), held equal to it
 * by `__tests__/unit/lib/settings/attention.test.ts`. Stated here because the
 * settings schemas cannot be loaded in the Angular app's bundle:
 * `lib/schemas/common.types.ts` reaches the server's logger.
 */
export const CONCIERGE_ON_DUTY_BY_DEFAULT = true

export type AttentionConditionId =
  | 'profile-key'
  | 'concierge-off-duty'
  | 'memory-backfill'
  | 'failed-task'
  | 'plugin-error'

export interface AttentionChip {
  id: AttentionConditionId
  label: string
  /** The card that fixes it. */
  card: string
  group: SettingsGroupId
  /** For a missing-key chip with one troubled provider: the provider card to open. */
  provider?: string
}

export interface AttentionApiKeyRow {
  id: string
  provider: string
}

export interface AttentionProfileRow {
  id: string
  name: string
  provider: string
  apiKeyId?: string | null
}

export interface AttentionProviderRow {
  name: string
  configRequirements?: { requiresApiKey?: boolean }
}

function chip(id: AttentionConditionId, label: string, cardId: string): AttentionChip {
  const card = getSettingsCard(cardId)
  if (!card) throw new Error(`Attention chip ${id} points at unregistered card ${cardId}`)
  // A hosted card's chip opens its host (the Providers card) — the missing key
  // is fixed from the provider's own card.
  const target = card.hostedBy ? getSettingsCard(card.hostedBy)! : card
  return { id, label, card: target.id, group: target.group }
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** Profiles that cannot work as configured: a key that is gone, a required key never given, a provider plugin absent. */
export function findTroubledProfiles(input: {
  apiKeys: AttentionApiKeyRow[] | undefined
  providers: AttentionProviderRow[] | undefined
  connectionProfiles: AttentionProfileRow[]
  imageProfiles: AttentionProfileRow[]
  embeddingProfiles: AttentionProfileRow[]
}): AttentionProfileRow[] {
  const { apiKeys, providers } = input
  if (!apiKeys) return []
  const keyIds = new Set(apiKeys.map((k) => k.id))
  const providerByName = providers ? new Map(providers.map((p) => [p.name, p])) : null
  const missingKey = (p: AttentionProfileRow) => !!p.apiKeyId && !keyIds.has(p.apiKeyId)

  const troubled: AttentionProfileRow[] = []
  for (const p of input.connectionProfiles) {
    const provider = providerByName?.get(p.provider)
    const pluginAbsent = providerByName !== null && !provider
    const keyRequiredButAbsent = !!provider?.configRequirements?.requiresApiKey && !p.apiKeyId
    if (missingKey(p) || pluginAbsent || keyRequiredButAbsent) troubled.push(p)
  }
  for (const p of [...input.imageProfiles, ...input.embeddingProfiles]) {
    if (missingKey(p)) troubled.push(p)
  }
  return troubled
}

/** `GET /api/v1/memories?action=backfill-embeddings`, as far as the strip reads it. */
export interface BackfillProgressResponse {
  progress: { remaining: number; inFlight: number }
}

/** `GET /api/v1/system/tools?action=tasks-queue`, as far as the strip reads it. */
export interface TasksQueueStatsResponse {
  stats: { failed: number }
}

/** What the strip reads, each part undefined (or null) until its request has answered. */
export interface AttentionInput {
  settings: { conciergeSettings?: Partial<ConciergeSettings> | null } | null | undefined
  apiKeys: AttentionApiKeyRow[] | undefined
  providers: AttentionProviderRow[] | undefined
  connectionProfiles: AttentionProfileRow[]
  imageProfiles: AttentionProfileRow[]
  embeddingProfiles: AttentionProfileRow[]
  backfill: BackfillProgressResponse | undefined
  tasks: TasksQueueStatsResponse | undefined
  plugins: PluginsResponse<unknown> | undefined
}

/** The lit chips, in their fixed order. */
export function attentionChips(input: AttentionInput): AttentionChip[] {
  const { apiKeys, providers, settings } = input
  const lit: AttentionChip[] = []

  const troubled = findTroubledProfiles({
    apiKeys,
    providers,
    connectionProfiles: input.connectionProfiles,
    imageProfiles: input.imageProfiles,
    embeddingProfiles: input.embeddingProfiles,
  })
  if (troubled.length > 0) {
    const troubledProviders = new Set(troubled.map((p) => p.provider))
    lit.push({
      ...chip(
        'profile-key',
        troubled.length === 1
          ? `“${troubled[0].name}” is missing its key or provider`
          : `${plural(troubled.length, 'profile is', 'profiles are')} missing a key or provider`,
        'api-keys',
      ),
      ...(troubledProviders.size === 1 ? { provider: troubled[0].provider } : {}),
    })
  }

  if (settings && !(settings.conciergeSettings?.enabled ?? CONCIERGE_ON_DUTY_BY_DEFAULT)) {
    lit.push(chip('concierge-off-duty', 'The Concierge is off duty', 'on-duty'))
  }

  const remaining = input.backfill?.progress?.remaining ?? 0
  if (remaining > 0) {
    lit.push(chip('memory-backfill', `${plural(remaining, 'memory awaits', 'memories await')} an embedding`, 'memory-backfill'))
  }

  const failed = input.tasks?.stats?.failed ?? 0
  if (failed > 0) {
    lit.push(chip('failed-task', `${plural(failed, 'background task has', 'background tasks have')} failed`, 'tasks-queue'))
  }

  // Refused by the scan, or switched on and failed to load (#586).
  const pluginErrors = pluginProblemCount(input.plugins)
  if (pluginErrors > 0) {
    lit.push(chip('plugin-error', `${plural(pluginErrors, 'plugin needs', 'plugins need')} attention`, 'plugins'))
  }

  return lit
}

/** Where a chip leads: its card, and for a missing key its one provider's card inside it. */
export function attentionChipHref(c: AttentionChip): string {
  return c.provider ? `${settingsCardHref(c.card)}&provider=${encodeURIComponent(c.provider)}` : settingsCardHref(c.card)
}
