/**
 * Tabbed workspace — shared types.
 *
 * The workspace is a two-pane (left/right) tab host that renders every open
 * tab's view kept-alive (hidden via CSS, never unmounted) so streaming Salon
 * conversations survive tab switches. See
 * `docs/developer/features/complete/tabbed-workspace.md` and
 * `docs/developer/decisions/ADR-0001-tabbed-workspace-routing.md`.
 *
 * @module lib/workspace/types
 */

export type PaneId = 'left' | 'right'

/**
 * The kind of surface a tab renders. `help` is intentionally absent — Help
 * stays a floating modal. `terminal` and `document` are child tabs of a Salon
 * tab (linked via `parentTabId`). `wardrobe` is a tab only when opened from the
 * left rail (the chat-scoped path keeps its dialog).
 */
export type TabKind =
  | 'home'
  | 'salon' // payload: { chatId: string }
  | 'salon-list' // the all-chats list (`/salon` without a conversation)
  | 'terminal' // payload: { chatId: string; sessionId?: string } — child of a salon tab (Ariel)
  | 'document' // payload: { chatId: string; chatDocumentId: string } — child of a salon tab (Librarian)
  | 'aurora'
  | 'prospero'
  | 'scriptorium'
  | 'settings' // payload: SettingsTabPayload (deep-link target)
  | 'files'
  | 'photos'
  | 'scenarios'
  | 'brahma'
  | 'wardrobe' // payload: { characterId?: string } — RAIL-opened only; NO chatId
  | 'inventory' // payload: { characterId?: string; projectId?: string } — RAIL-opened only; NO chatId
  | 'atlas' // payload: { characterId?: string; projectId?: string } — RAIL-opened only; NO chatId
  | 'profile' // the user's profile page
  | 'about' // the About page
  | 'generate-image' // standalone (chat-less) image generation
  | 'document-standalone' // standalone (chat-less) Document Mode editor — payload: DocumentStandaloneTabPayload
  | 'character-new' // the create-a-character form
  | 'character' // payload: CharacterTabPayload — the one character page (`/aurora/[id]`)
  | 'settings-wizard' // the provider setup wizard, re-entered from Settings
  | 'custom-tools' // Pascal's Workbench — payload: CustomToolsTabPayload (absent = library view)
  | 'theme-editor' // Calliope's theme editor — payload: ThemeEditorTabPayload (absent = the draft list)
  | 'theme-specimens' // Calliope's specimen gallery — no payload; wears whatever theme is shown
  | 'search-replace' // the Library's global Search & Replace — no payload

/**
 * Every `TabKind`, as a runtime list. The one source for the persistence
 * schema's `z.enum` and the `?open=` intent's allow-list. The `satisfies`
 * clause rejects typos/removed kinds, and the exhaustiveness assertion below
 * rejects a `TabKind` added to the type but forgotten here — either would
 * otherwise let a valid persisted tab fail validation, or a valid deep link
 * be refused.
 */
export const TAB_KINDS = [
  'home',
  'salon',
  'salon-list',
  'terminal',
  'document',
  'aurora',
  'prospero',
  'scriptorium',
  'settings',
  'files',
  'photos',
  'scenarios',
  'brahma',
  'wardrobe',
  'inventory',
  'atlas',
  'profile',
  'about',
  'generate-image',
  'document-standalone',
  'character-new',
  'character',
  'settings-wizard',
  'custom-tools',
  'theme-editor',
  'theme-specimens',
  'search-replace',
] as const satisfies readonly TabKind[]

// Compile-time exhaustiveness: errors if any `TabKind` is missing above.
type _MissingTabKinds = Exclude<TabKind, (typeof TAB_KINDS)[number]>
const _assertAllTabKindsListed: _MissingTabKinds extends never ? true : never = true
void _assertAllTabKindsListed

/** Kind-specific tab payloads. */
export interface SalonTabPayload {
  chatId: string
}
export interface TerminalTabPayload {
  chatId: string
  sessionId?: string
}
export interface DocumentTabPayload {
  chatId: string
  /** Row id of the open chat_documents record this tab edits. Several document
   * tabs may share a chatId — one per open document. */
  chatDocumentId: string
  /** Cached title for the tab label (the document's display title). */
  displayTitle?: string
}
/**
 * A chat-less Document Mode tab (opened from the left rail). The tab itself is
 * the only record of the open — there is no chat_documents row and no chat to
 * notify of edits.
 */
export interface DocumentStandaloneTabPayload {
  /**
   * Client-minted identity key. For existing files the opener derives it from
   * the file's identity (scope/mount/path) so reopening the same file focuses
   * the existing tab; for new blank documents it's a fresh uuid. Stable across
   * renames (the payload's filePath updates, the key does not).
   */
  docKey: string
  scope: 'document_store' | 'general'
  mountPoint?: string | null
  /**
   * Unset while a brand-new blank document is being created; filled in via a
   * payload refresh once the server names it, so a persisted tab reopens the
   * real file.
   */
  filePath?: string
  /** Folder (relative to scope root) for a new blank document. */
  targetFolder?: string
  /** Cached title for the tab label. */
  displayTitle?: string
}
/**
 * Identity key for a standalone document tab. Existing files key by identity
 * (scope/mount/path) so reopening the same file focuses its existing tab; a
 * new blank document (no filePath yet) gets a fresh uuid so several blanks can
 * coexist.
 */
export function standaloneDocKey(
  scope: DocumentStandaloneTabPayload['scope'],
  mountPoint: string | null | undefined,
  filePath: string | null | undefined,
): string {
  if (filePath) return `${scope}:${mountPoint ?? ''}:${filePath}`
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `doc-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
}

/**
 * Optional drill-in payloads for the list surfaces. A deep link (e.g.
 * `/prospero/<id>`) opens the singleton tab with the target preselected; the
 * view renders that detail in place. Absent payload = the plain list.
 */
export interface ProsperoTabPayload {
  projectId?: string
}
export interface ScriptoriumTabPayload {
  storeId?: string
}
export interface AuroraTabPayload {
  groupId?: string
}

/** A settings deep link — see `resolveSettingsLink` (`lib/settings/registry.ts`). */
export interface SettingsTabPayload {
  group?: string
  /** Legacy eight-tab id, bridged to a group. */
  tab?: string
  section?: string
  persona?: string
  q?: string
  /** A provider card to open inside Connections → Providers. */
  provider?: string
  /** An activity kind the Tasks Queue card's list opens filtered to. */
  kind?: string
}
export interface WardrobeTabPayload {
  characterId?: string
}
export interface InventoryTabPayload {
  characterId?: string
  projectId?: string
}
export interface AtlasTabPayload {
  characterId?: string
  projectId?: string
}
/**
 * The one character page. `section` deep-links one of its six sections
 * (`lib/characters/page-sections.ts`). A `?action=chat` deep link is not
 * carried here — it opens the New Chat modal once, beside the tab.
 */
export interface CharacterTabPayload {
  characterId: string
  section?: string
  /** A card on the page to reveal and scroll to (`?anchor=`), checked by `resolveCharacterPageAnchor`. */
  anchor?: string
}
/**
 * Pascal's Workbench. No payload = the library view. A `mountPointId` + `path`
 * pair opens one definition in the builder (one tab per open definition, like
 * the character page); `create` opens the builder on a fresh draft, with
 * `mountPointId` preselecting the destination.
 */
export interface CustomToolsTabPayload {
  mountPointId?: string
  path?: string
  create?: boolean
}

/**
 * Calliope's theme editor. One tab (it owns the app-wide theme preview); a
 * `draftId` opens that draft, absent = the list of drafts.
 */
export interface ThemeEditorTabPayload {
  draftId?: string
}

export interface WorkspaceTab {
  /** Stable uuid. */
  id: string
  kind: TabKind
  /** Kind-specific payload (e.g. `{ chatId }`). */
  payload?: unknown
  /** Shown on the tab. */
  title: string
  icon?: string
  /** For terminal/document: the salon tab they belong to. */
  parentTabId?: string
}

export interface PaneState {
  /** Tab ids in display order. */
  order: string[]
  /** The visible tab in this pane. */
  activeTabId: string | null
}

export interface WorkspaceState {
  tabs: Record<string, WorkspaceTab>
  panes: {
    left: PaneState
    /** `null` = unsplit (single full-width pane). */
    right: PaneState | null
  }
  /** Last-interacted pane; new rail-opened tabs land here. Default `'left'`. */
  focusedPane: PaneId
  /** Left pane fraction of width when split (0..1). Persisted. */
  splitRatio: number
}

/** Default split ratio (panes evenly split). */
export const DEFAULT_SPLIT_RATIO = 0.5

/**
 * Min/max left-pane fraction so neither pane becomes unusably narrow. Mirrors
 * the spirit of the Chat Sidebar's `MIN_CHAT_WIDTH` guard, expressed as a
 * fraction so it is viewport-independent in the reducer (pixel clamping happens
 * in the divider drag handler).
 */
export const MIN_SPLIT_RATIO = 0.2
export const MAX_SPLIT_RATIO = 0.8
