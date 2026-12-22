/**
 * The workspace address: `/workspace?open=<kind>&…`, in both directions.
 *
 * `parseWorkspaceIntent` reads the `?open=` vocabulary the old per-surface
 * routes redirect to (and that a copied address carries); `workspaceAddressFor`
 * writes the same vocabulary for one tab, so a reload or a pasted address
 * lands on that tab. The pathname is always `/workspace`: a query change keeps
 * the workspace page mounted, so writing the address never tears down a
 * streaming Salon (ADR-0001, amended in 4.17).
 *
 * One-shot extras (`msg`, `action=chat`, `open=new-chat`) are read but never
 * written: an address names a tab, not something to do once.
 *
 * This is not `hrefForTabIntent` (`route-to-intent.ts`), which answers the
 * per-surface path the help chat uses as page context.
 *
 * @module lib/navigation/workspace-address
 */

import { resolveCharacterPageAnchor, resolveCharacterPageSection } from '@/lib/characters/page-sections'
import {
  TAB_KINDS,
  standaloneDocKey,
  type DocumentStandaloneTabPayload,
  type TabKind,
  type WorkspaceTab,
} from '@/lib/workspace/types'

/** The address of the workspace with nothing reopenable in front. */
export const WORKSPACE_PATH = '/workspace'

const OPENABLE_KINDS: ReadonlySet<TabKind> = new Set<TabKind>(TAB_KINDS)

/** Kinds bound to a conversation: they need a `chatId`. */
export const CHAT_BOUND_KINDS: ReadonlySet<TabKind> = new Set<TabKind>(['salon', 'terminal', 'document'])

/** Things a link asks for once, beside the tab. Never written into an address. */
export interface WorkspaceIntentExtras {
  /** A message to scroll a Salon to (`/salon/<id>?msg=`). */
  msg?: string
  /** `chat` on a character link: also open the New Chat modal for it. */
  action?: string
}

export interface NewChatIntentPayload {
  projectId?: string
  characterId?: string
  autonomous: boolean
}

export type WorkspaceIntent =
  | { kind: 'new-chat'; payload: NewChatIntentPayload; extras: WorkspaceIntentExtras }
  | { kind: TabKind; payload?: unknown; extras: WorkspaceIntentExtras }

/**
 * The open-tab intent a query names, or null when it names none (no `open`,
 * an unknown kind, or a kind missing the id it needs).
 */
export function parseWorkspaceIntent(params: URLSearchParams): WorkspaceIntent | null {
  const open = params.get('open')
  if (!open) return null

  const extras: WorkspaceIntentExtras = {
    msg: params.get('msg') || undefined,
    action: params.get('action') || undefined,
  }

  // `open=new-chat` (the /salon/new redirect) is a modal, not a tab.
  if (open === 'new-chat') {
    return {
      kind: 'new-chat',
      payload: {
        projectId: params.get('projectId') ?? undefined,
        characterId: params.get('characterId') ?? undefined,
        autonomous: params.get('autonomous') === '1',
      },
      extras,
    }
  }

  // `character-view` / `character-edit` are the retired kinds of the one
  // character page; an old `?open=` link still lands on it.
  const kind = (open === 'character-view' || open === 'character-edit' ? 'character' : open) as TabKind
  if (!OPENABLE_KINDS.has(kind)) return null

  const chatId = params.get('chatId') || undefined
  const tab = params.get('tab') || undefined
  const section = params.get('section') || undefined
  const characterId = params.get('characterId') || undefined
  const projectId = params.get('projectId') || undefined

  // Chat-bound kinds need a chatId and the character page a characterId.
  if (CHAT_BOUND_KINDS.has(kind) && !chatId) return null
  if (kind === 'character' && !characterId) return null

  let payload: unknown
  switch (kind) {
    case 'salon':
      payload = { chatId }
      break
    case 'terminal': {
      const sessionId = params.get('sessionId') || undefined
      payload = { chatId, ...(sessionId ? { sessionId } : {}) }
      break
    }
    case 'document': {
      const chatDocumentId = params.get('chatDocumentId') || undefined
      payload = { chatId, ...(chatDocumentId ? { chatDocumentId } : {}) }
      break
    }
    case 'settings':
      payload = {
        group: params.get('group') || undefined,
        tab,
        section,
        persona: params.get('persona') || undefined,
        q: params.get('q') || undefined,
        provider: params.get('provider') || undefined,
        kind: params.get('kind') || undefined,
      }
      break
    case 'custom-tools': {
      const mountPointId = params.get('mount') || undefined
      const path = params.get('path') || undefined
      const create = params.get('new') === '1' || undefined
      payload = mountPointId || path || create ? { mountPointId, path, create } : undefined
      break
    }
    case 'theme-editor': {
      const draftId = params.get('draft') || undefined
      payload = draftId ? { draftId } : undefined
      break
    }
    case 'wardrobe':
      payload = characterId ? { characterId } : undefined
      break
    case 'inventory':
    case 'atlas':
      payload = characterId || projectId
        ? { ...(characterId && { characterId }), ...(projectId && { projectId }) }
        : undefined
      break
    case 'character': {
      const sectionId = resolveCharacterPageSection(section, tab)
      const anchor = resolveCharacterPageAnchor(params.get('anchor'))
      payload = { characterId, ...(sectionId ? { section: sectionId } : {}), ...(anchor ? { anchor } : {}) }
      break
    }
    case 'prospero':
      payload = projectId ? { projectId } : undefined
      break
    case 'scriptorium': {
      const storeId = params.get('storeId') || undefined
      payload = storeId ? { storeId } : undefined
      break
    }
    case 'aurora': {
      const groupId = params.get('groupId') || undefined
      payload = groupId ? { groupId } : undefined
      break
    }
    case 'document-standalone': {
      const scope: DocumentStandaloneTabPayload['scope'] =
        params.get('scope') === 'document_store' ? 'document_store' : 'general'
      const filePath = params.get('filePath') || undefined
      const mountPoint = params.get('mountPoint') || undefined
      const targetFolder = params.get('targetFolder') || undefined
      payload = {
        docKey: standaloneDocKey(scope, mountPoint ?? null, filePath),
        scope,
        mountPoint: mountPoint ?? null,
        filePath,
        targetFolder,
      } satisfies DocumentStandaloneTabPayload
      break
    }
    default:
      payload = undefined
  }

  return { kind, payload, extras }
}

/** One string field of a payload, or undefined. */
function field(payload: unknown, key: string): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const value = (payload as Record<string, unknown>)[key]
  return typeof value === 'string' && value ? value : undefined
}

function addressOf(kind: TabKind, entries: Record<string, string | undefined> = {}): string {
  const sp = new URLSearchParams()
  sp.set('open', kind)
  for (const [key, value] of Object.entries(entries)) {
    if (value) sp.set(key, value)
  }
  return `${WORKSPACE_PATH}?${sp.toString()}`
}

/**
 * Canonical address of a tab, or `/workspace` for a tab with nothing
 * reopenable (no tab, a standalone document not yet saved, a chat-bound tab
 * without its chat). The inverse of {@link parseWorkspaceIntent}.
 */
export function workspaceAddressFor(tab: Pick<WorkspaceTab, 'kind' | 'payload'> | null | undefined): string {
  if (!tab) return WORKSPACE_PATH
  const { kind, payload } = tab
  switch (kind) {
    case 'salon':
    case 'terminal':
    case 'document': {
      const chatId = field(payload, 'chatId')
      if (!chatId) return WORKSPACE_PATH
      if (kind === 'terminal') return addressOf(kind, { chatId, sessionId: field(payload, 'sessionId') })
      if (kind === 'document') return addressOf(kind, { chatId, chatDocumentId: field(payload, 'chatDocumentId') })
      return addressOf(kind, { chatId })
    }
    case 'settings':
      return addressOf(kind, {
        group: field(payload, 'group'),
        tab: field(payload, 'tab'),
        section: field(payload, 'section'),
        persona: field(payload, 'persona'),
        q: field(payload, 'q'),
        provider: field(payload, 'provider'),
        kind: field(payload, 'kind'),
      })
    case 'custom-tools': {
      const create = !!payload && typeof payload === 'object' && (payload as { create?: unknown }).create === true
      return addressOf(kind, {
        mount: field(payload, 'mountPointId'),
        path: field(payload, 'path'),
        new: create ? '1' : undefined,
      })
    }
    case 'theme-editor':
      return addressOf(kind, { draft: field(payload, 'draftId') })
    case 'wardrobe':
      return addressOf(kind, { characterId: field(payload, 'characterId') })
    case 'inventory':
    case 'atlas':
      return addressOf(kind, { characterId: field(payload, 'characterId'), projectId: field(payload, 'projectId') })
    case 'character': {
      const characterId = field(payload, 'characterId')
      if (!characterId) return WORKSPACE_PATH
      return addressOf(kind, {
        characterId,
        section: field(payload, 'section'),
        anchor: resolveCharacterPageAnchor(field(payload, 'anchor')),
      })
    }
    case 'prospero':
      return addressOf(kind, { projectId: field(payload, 'projectId') })
    case 'scriptorium':
      return addressOf(kind, { storeId: field(payload, 'storeId') })
    case 'aurora':
      return addressOf(kind, { groupId: field(payload, 'groupId') })
    case 'document-standalone': {
      // A blank document has no file to reopen until the server names it.
      const filePath = field(payload, 'filePath')
      if (!filePath) return WORKSPACE_PATH
      const scope = field(payload, 'scope') === 'document_store' ? 'document_store' : 'general'
      return addressOf(kind, { scope, mountPoint: field(payload, 'mountPoint'), filePath })
    }
    default:
      return OPENABLE_KINDS.has(kind) ? addressOf(kind) : WORKSPACE_PATH
  }
}

/**
 * The open tab a standalone-document intent names, matched by its file
 * (scope, store, path) rather than its `docKey`: a document created blank, or
 * renamed since, keeps the key it was minted with, so a key derived from the
 * address would not find it.
 */
export function findStandaloneDocumentTab(
  tabs: Record<string, WorkspaceTab>,
  payload: DocumentStandaloneTabPayload,
): WorkspaceTab | null {
  if (!payload.filePath) return null
  for (const tab of Object.values(tabs)) {
    if (tab.kind !== 'document-standalone') continue
    const p = tab.payload as Partial<DocumentStandaloneTabPayload> | undefined
    if (
      p?.filePath === payload.filePath &&
      (p.scope ?? 'general') === payload.scope &&
      (p.mountPoint ?? null) === (payload.mountPoint ?? null)
    ) {
      return tab
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// What the address's one reader and writer asks of the window (moved from
// `components/workspace/WorkspaceAddress.tsx` so the Angular workspace's
// address binding shares it: 5.0 port, A6)
// ---------------------------------------------------------------------------

/** How long a Back/Forward mark waits for the router to commit its URL. */
export const TRAVERSAL_MARK_MAX_AGE_MS = 2000

/** The current address, as the writer compares it. */
export function currentWorkspaceAddress(): string {
  return window.location.pathname + window.location.search
}

/**
 * Whether this document was itself loaded by Back or Forward at the address
 * it shows now (not a later in-app navigation back to the workspace).
 */
export function documentLoadedByTraversal(): boolean {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return false
  const entry = performance.getEntriesByType('navigation')[0] as (PerformanceEntry & { type?: string }) | undefined
  return entry?.type === 'back_forward' && entry.name === window.location.href
}
