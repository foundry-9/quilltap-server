/**
 * Tabbed workspace — localStorage persistence.
 *
 * Serializes {@link WorkspaceState} to a per-instance localStorage key and
 * hydrates it back, validating the shape (Zod) and pruning tabs that reference
 * entities which no longer exist (e.g. a persisted `chatId` whose chat was
 * deleted, or a terminal/document child tab whose parent Salon tab is gone).
 * No DB. The one in-place upgrade is {@link upgradeLegacyTab}, which folds the
 * retired `character-view` / `character-edit` kinds into `character`; a static
 * tab's title and icon are re-derived from the label table on the way in
 * (`withRestoredTabMeta`). Pure (no
 * `window` access) so it can be unit tested.
 *
 * @module lib/workspace/workspace-persistence
 */

import { z } from 'zod'
import {
  TAB_KINDS,
  type PaneState,
  type WorkspaceState,
  type WorkspaceTab,
} from './types'
import { clampSplitRatio, createInitialState, normalizePanes } from './workspace-reducer'
import { withRestoredTabMeta } from './tab-meta'
import { resolveCharacterPageSection } from '@/lib/characters/page-sections'

/** localStorage key base. Scoped per instance by {@link workspaceStorageKey}. */
export const WORKSPACE_STORAGE_KEY_BASE = 'quilltap.workspace.layout'

/**
 * Per-instance storage key. The instance id keeps layouts from leaking between
 * instances sharing a browser origin; falls back to the unscoped base when no
 * instance id is available (the common single-instance case).
 */
export function workspaceStorageKey(instanceId?: string | null): string {
  return instanceId ? `${WORKSPACE_STORAGE_KEY_BASE}.${instanceId}` : WORKSPACE_STORAGE_KEY_BASE
}

// `TAB_KINDS` (lib/workspace/types.ts) lists every `TabKind` with a
// compile-time exhaustiveness check, so a valid persisted tab can never fail
// validation. (Deserialization is resilient to unknown kinds regardless: an
// unlisted kind drops only its own tab, never the whole saved layout.)
const WorkspaceTabSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(TAB_KINDS),
  payload: z.unknown().optional(),
  title: z.string(),
  icon: z.string().optional(),
  parentTabId: z.string().optional(),
})

const PaneStateSchema = z.object({
  order: z.array(z.string()),
  activeTabId: z.string().nullable(),
})

// The outer shape is validated strictly, but `tabs` is validated leniently here
// (each entry re-checked individually below) so a single malformed or
// unknown-kind tab drops only itself rather than failing the whole parse and
// discarding the user's entire saved layout. Dangling pane references left by a
// dropped tab are cleaned up by {@link pruneWorkspaceState}.
const WorkspaceStateSchema = z.object({
  tabs: z.record(z.string(), z.unknown()),
  panes: z.object({
    left: PaneStateSchema,
    right: PaneStateSchema.nullable(),
  }),
  focusedPane: z.enum(['left', 'right']),
  splitRatio: z.number(),
})

/**
 * Upgrade a persisted tab written by an older build. The character page used to
 * be two tab kinds, `character-view` and `character-edit`, each carrying the
 * old page's `?tab=`; both are now the one `character` kind, with the old tab
 * mapped onto its section. Anything else passes through untouched.
 */
export function upgradeLegacyTab(rawTab: unknown): unknown {
  if (!rawTab || typeof rawTab !== 'object') return rawTab
  const tab = rawTab as Record<string, unknown>
  if (tab.kind !== 'character-view' && tab.kind !== 'character-edit') return rawTab
  const payload = (tab.payload ?? {}) as { characterId?: unknown; tab?: unknown }
  const characterId = typeof payload.characterId === 'string' ? payload.characterId : undefined
  const section = resolveCharacterPageSection(
    undefined,
    typeof payload.tab === 'string' ? payload.tab : undefined,
  )
  return {
    ...tab,
    kind: 'character',
    payload: characterId ? { characterId, ...(section ? { section } : {}) } : undefined,
    title: 'Character',
    icon: 'characters',
  }
}

export function serializeWorkspaceState(state: WorkspaceState): string {
  return JSON.stringify(state)
}

/**
 * Parse + shape-validate. Returns `null` only when the top-level structure is
 * malformed; individual tabs that fail validation (e.g. an unknown `kind` from a
 * newer or older build) are dropped rather than discarding the whole state.
 */
export function deserializeWorkspaceState(raw: string | null | undefined): WorkspaceState | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    const result = WorkspaceStateSchema.safeParse(parsed)
    if (!result.success) return null

    const tabs: Record<string, WorkspaceTab> = {}
    // A layout from before the character page was unified may hold a view tab
    // and an edit tab for the same character; both now upgrade to the same
    // `character` tab, so only the first is kept (the pane reference to the
    // other is cleaned up by pruning).
    const characterTabs = new Set<string>()
    for (const [id, rawTab] of Object.entries(result.data.tabs)) {
      const tab = WorkspaceTabSchema.safeParse(upgradeLegacyTab(rawTab))
      if (!tab.success) continue
      if (tab.data.kind === 'character') {
        const characterId = (tab.data.payload as { characterId?: string } | undefined)?.characterId
        if (!characterId || characterTabs.has(characterId)) continue
        characterTabs.add(characterId)
      }
      // A static tab's saved title and icon are a cache of the label table:
      // take them from the table, so a relabelled screen reads its new name
      // at once. A tab its view names keeps what was saved.
      tabs[id] = withRestoredTabMeta(tab.data as WorkspaceTab)
    }

    return {
      tabs,
      panes: result.data.panes,
      focusedPane: result.data.focusedPane,
      splitRatio: result.data.splitRatio,
    } as WorkspaceState
  } catch {
    return null
  }
}

export interface PruneOptions {
  /** Returns whether a referenced chat still exists. Default: everything valid. */
  isChatValid?: (chatId: string) => boolean
}

/**
 * Drop dead tabs and re-normalize the layout:
 * - Salon/terminal/document tabs whose chat is invalid are removed.
 * - Child tabs (terminal/document) orphaned by a removed parent are removed.
 * - Pane orders are filtered to surviving tabs; active references repaired.
 * - An emptied right pane collapses; an emptied left pane is filled from the
 *   right; if everything is gone, falls back to a fresh home tab.
 */
export function pruneWorkspaceState(
  state: WorkspaceState,
  opts: PruneOptions,
  homeFallbackId: string
): WorkspaceState {
  const isChatValid = opts.isChatValid ?? (() => true)

  // 1. Tabs that survive on their own merits (chat existence).
  const surviving = new Set<string>()
  for (const tab of Object.values(state.tabs)) {
    let keep = true
    if (tab.kind === 'salon' || tab.kind === 'terminal' || tab.kind === 'document') {
      const chatId = (tab.payload as { chatId?: string } | undefined)?.chatId
      keep = Boolean(chatId) && isChatValid(chatId as string)
    }
    // Document tabs are now keyed by an open document id; drop pre-multi-doc
    // document tabs that lack one (the Salon re-opens proper per-document tabs
    // from the server on mount). Whether the specific document is still open is
    // reconciled by the Salon view, not here.
    if (keep && tab.kind === 'document') {
      const chatDocumentId = (tab.payload as { chatDocumentId?: string } | undefined)?.chatDocumentId
      keep = Boolean(chatDocumentId)
    }
    // Standalone document tabs need a resolved file to reopen. A payload still
    // missing its filePath (a blank doc whose payload refresh never landed)
    // would mint a fresh untitled document on every reload — drop it instead.
    if (keep && tab.kind === 'document-standalone') {
      const payload = tab.payload as { docKey?: string; filePath?: string } | undefined
      keep = Boolean(payload?.docKey && payload?.filePath)
    }
    if (keep) surviving.add(tab.id)
  }

  // 2. Drop child tabs whose parent did not survive (fixpoint for chains).
  let changed = true
  while (changed) {
    changed = false
    for (const tab of Object.values(state.tabs)) {
      if (!surviving.has(tab.id)) continue
      if (tab.parentTabId && !surviving.has(tab.parentTabId)) {
        surviving.delete(tab.id)
        changed = true
      }
    }
  }

  // 3. Rebuild tabs map (surviving + real objects only).
  const tabs: Record<string, WorkspaceTab> = {}
  for (const id of surviving) {
    if (state.tabs[id]) tabs[id] = state.tabs[id]
  }

  // 4. Rebuild pane orders, keeping original order, dropping non-survivors and
  //    ids with no backing tab.
  const leftOrder = state.panes.left.order.filter((id) => tabs[id])
  const rightOrder = state.panes.right
    ? state.panes.right.order.filter((id) => tabs[id])
    : null

  // Any surviving tab not placed in a pane (corruption) → append to left.
  const placed = new Set<string>([...leftOrder, ...(rightOrder ?? [])])
  for (const id of Object.keys(tabs)) {
    if (!placed.has(id)) leftOrder.push(id)
  }

  const leftActive =
    state.panes.left.activeTabId && leftOrder.includes(state.panes.left.activeTabId)
      ? state.panes.left.activeTabId
      : leftOrder[0] ?? null
  const left: PaneState = { order: leftOrder, activeTabId: leftActive }

  const right: PaneState | null =
    rightOrder && rightOrder.length > 0
      ? {
          order: rightOrder,
          activeTabId:
            state.panes.right && state.panes.right.activeTabId && rightOrder.includes(state.panes.right.activeTabId)
              ? state.panes.right.activeTabId
              : rightOrder[0] ?? null,
        }
      : null

  // 5. Collapse / promote / home-fallback, exactly as the reducer does after
  //    a close.
  return normalizePanes(
    { tabs, panes: { left, right }, focusedPane: state.focusedPane, splitRatio: clampSplitRatio(state.splitRatio) },
    homeFallbackId,
  )
}

/**
 * One-shot hydrate: deserialize, prune dead tabs, and fall back to a fresh home
 * tab when there is nothing usable. `homeFallbackId` must be a fresh uuid.
 */
export function hydrateWorkspaceState(
  raw: string | null | undefined,
  opts: PruneOptions,
  homeFallbackId: string
): WorkspaceState {
  const parsed = deserializeWorkspaceState(raw)
  if (!parsed) return createInitialState(homeFallbackId)
  return pruneWorkspaceState(parsed, opts, homeFallbackId)
}

/**
 * The saved layout for this instance. A layout saved before layouts were
 * scoped (#663) sits under the unscoped key: the first instance to load after
 * the upgrade takes it over (moved to its own key, the unscoped copy removed),
 * so a second instance on the origin does not inherit it. Tabs it holds for
 * chats this instance lacks are dropped after hydration.
 */
export function readScopedLayout(storage: Storage, storageKey: string, instanceId: string | null): string | null {
  const own = storage.getItem(storageKey)
  if (own || !instanceId) return own
  const unscopedKey = workspaceStorageKey(null)
  const legacy = storage.getItem(unscopedKey)
  if (!legacy) return null
  try {
    storage.setItem(storageKey, legacy)
    storage.removeItem(unscopedKey)
  } catch {
    // Storage full or unavailable: use the legacy layout this once.
  }
  return legacy
}
