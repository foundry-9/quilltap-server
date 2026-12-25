/**
 * The one place a tab's words live: the label table (rail text, tab title and
 * page heading for every destination), the title of a tab that shows one
 * entity, and the browser's title for the tab in front.
 *
 * Used by the reducer when it has to mint a tab on its own (the home fallback)
 * and by the provider's `openTab` convenience when a caller does not supply an
 * explicit title/icon. The navigation registry reads each destination's rail
 * text from {@link DEFAULT_TAB_META}, and `PageTitle` reads its heading from
 * it. A view that shows one entity pushes {@link entityTabTitle} through
 * `tabTitle`; the document-title service writes {@link browserTitle}.
 *
 * Labels are plain, with the house name after them (owner decision 15,
 * docs/developer/features/complete/refactor-4-17-dialogs-feedback-wording.md §5.5):
 * "Settings · The Foundry". A house suffix is added only where the destination
 * is the house feature itself.
 *
 * @module lib/workspace/tab-meta
 */

import type { SettingsTabPayload, TabKind, WorkspaceTab } from './types'
import { getSettingsGroup, isSettingsPersona, resolveSettingsLink } from '@/lib/settings/registry'
import { DEFAULT_SUBSYSTEM_DEFINITIONS } from '@/lib/foundry/subsystem-defaults'

export interface TabMeta {
  /** Rail text and the first part of every title. */
  label: string
  /** The house name shown after the label: "Settings · The Foundry". */
  houseName?: string
  /** Derived: the label, or label + {@link TITLE_SEPARATOR} + house name. */
  title: string
  /** Canonical icon name from the icon registry. */
  icon: string
  /** Help slug (a file name in `help/`, without `.md`) for the page header's help link. */
  help?: string
}

/** Between a label and its house name, and between a settings label and where a deep link points. */
export const TITLE_SEPARATOR = ' · '

/** A tab title: the label, then the house name when there is one. */
export function composeTabTitle(label: string, houseName?: string): string {
  return houseName ? `${label}${TITLE_SEPARATOR}${houseName}` : label
}

function meta(label: string, icon: string, extra: { houseName?: string; help?: string } = {}): TabMeta {
  return { label, ...extra, title: composeTabTitle(label, extra.houseName), icon }
}

/**
 * The label table, per kind. A tab that shows one entity (a chat, a character,
 * a document, a terminal, a Workbench definition) is retitled by its view once
 * the entity's name is known ({@link entityTabTitle}); a settings deep link is
 * titled by where it points. For those the rows here are the fallbacks.
 */
// Icon values must be canonical names from the icon registry
// (`lib/icons/registry.ts`).
export const DEFAULT_TAB_META: Record<TabKind, TabMeta> = {
  home: meta('Home', 'sparkles', { help: 'homepage' }),
  salon: meta('Conversation', 'chat'),
  'salon-list': meta('Chats', 'chat', { houseName: 'The Salon', help: 'chats' }),
  terminal: meta('Terminal', 'code'),
  document: meta('Document', 'file'),
  aurora: meta('Characters', 'characters', { houseName: 'Aurora', help: 'characters' }),
  prospero: meta('Projects', 'projects', { houseName: 'Prospero', help: 'projects' }),
  scriptorium: meta('The Scriptorium', 'scriptorium', { help: 'mount-points' }),
  settings: meta('Settings', 'settings', { houseName: 'The Foundry', help: 'settings' }),
  files: meta('Files', 'files', { help: 'files' }),
  photos: meta('My Photos', 'photos', { help: 'photo-gallery' }),
  scenarios: meta('Scenarios', 'scenarios', { help: 'general-scenarios' }),
  brahma: meta('Console', 'brahma-console', { houseName: 'Brahma', help: 'brahma-console' }),
  wardrobe: meta('Wardrobe', 'wardrobe', { help: 'wardrobe' }),
  inventory: meta('Inventory', 'inventory', { help: 'inventory' }),
  atlas: meta('Atlas', 'atlas', { help: 'atlas' }),
  profile: meta('Profile', 'profile', { help: 'profile' }),
  about: meta('About', 'info'),
  'generate-image': meta('Generate Image', 'image'),
  'document-standalone': meta('Document', 'file'),
  'character-new': meta('New Character', 'user-plus'),
  character: meta('Character', 'characters'),
  'settings-wizard': meta('Provider Setup', 'wand'),
  'custom-tools': meta('Custom Tools', 'wrench', { houseName: "Pascal's Workbench", help: 'pascals-workbench' }),
  'theme-editor': meta('Theme Editor', 'themes', { houseName: "Calliope's Atelier", help: 'theme-editor' }),
  'theme-specimens': meta('Theme Gallery', 'layers', { houseName: "Calliope's Specimens", help: 'theme-editor' }),
  'search-replace': meta('Search & Replace', 'search', { help: 'search-and-replace' }),
}

/**
 * Defaults for a tab of `kind`. A settings tab with a deep link is titled by
 * where it points: the persona for a lens, else the resolved group.
 */
export function defaultTabMeta(kind: TabKind, payload?: unknown): TabMeta {
  const meta = DEFAULT_TAB_META[kind]
  if (kind !== 'settings' || !payload) return meta
  const title = settingsTabTitle(payload as SettingsTabPayload)
  return title ? { ...meta, title } : meta
}

/**
 * `Settings · <group or persona>` for a settings deep link, or null when it
 * names nowhere. The deep link names where it points in place of the house name.
 */
export function settingsTabTitle(payload: SettingsTabPayload): string | null {
  const base = DEFAULT_TAB_META.settings.label
  if (isSettingsPersona(payload.persona)) {
    return composeTabTitle(base, DEFAULT_SUBSYSTEM_DEFINITIONS[payload.persona].name)
  }
  const link = resolveSettingsLink({
    get: (key: string) => {
      const value = payload[key as keyof SettingsTabPayload]
      return typeof value === 'string' ? value : null
    },
  })
  const group = link ? getSettingsGroup(link.group) : undefined
  return group ? composeTabTitle(base, group.title) : null
}

/**
 * The title of a tab that shows one entity. A chat, a character, a document
 * and a Workbench definition are titled by their name; a chat's terminal is
 * `Terminal: <chat title>`. A missing or blank name gives the kind's default.
 */
export function entityTabTitle(kind: TabKind, name: string | null | undefined): string {
  const trimmed = name?.trim()
  const fallback = DEFAULT_TAB_META[kind].title
  if (!trimmed) return fallback
  return kind === 'terminal' ? `${fallback}: ${trimmed}` : trimmed
}

/**
 * Kinds whose view names its own tab (through `tabTitle`, or the Salon's
 * `setTabTitle` for its child tabs). A saved title for one of these is the only
 * title the tab has until its view mounts or, for a chat and its terminal, until
 * the workspace has read the chat's title (`keepChatTabTitles`). `custom-tools`
 * is mixed: the editor names a tab that holds a tool, the library pushes the
 * table's title. Held against the `tabTitle` / `setTabTitle` callers by
 * `tab-meta-labels.test.ts`.
 */
export const VIEW_TITLED_TAB_KINDS = ['salon', 'character', 'document', 'terminal', 'document-standalone'] as const

/** Whether a tab's title comes from its view rather than the label table. */
export function isViewTitledTab(tab: Pick<WorkspaceTab, 'kind' | 'payload'>): boolean {
  if ((VIEW_TITLED_TAB_KINDS as readonly TabKind[]).includes(tab.kind)) return true
  if (tab.kind === 'custom-tools') {
    const payload = tab.payload as { mountPointId?: unknown; path?: unknown } | undefined
    return Boolean(payload?.mountPointId && payload?.path)
  }
  return false
}

/**
 * A tab read back from a saved layout. A tab its view names keeps its saved
 * title and icon; any other tab's title and icon are derived data (the label
 * table, and for a settings deep link where it points), so the saved copies
 * are replaced, and a relabelled screen reads its new name at once.
 */
export function withRestoredTabMeta<T extends Pick<WorkspaceTab, 'kind' | 'payload' | 'title' | 'icon'>>(tab: T): T {
  if (isViewTitledTab(tab)) return tab
  const { title, icon } = defaultTabMeta(tab.kind, tab.payload)
  if (title === tab.title && icon === tab.icon) return tab
  return { ...tab, title, icon }
}

/** The application's name, and the browser's whole title on the Home tab. */
export const APP_TITLE = 'Quilltap'

/**
 * The browser's title for the tab in front: `<tab title> — Quilltap`, the page
 * first because browser tabs and window menus cut the end; just `Quilltap` on
 * the Home tab or with no tab.
 */
export function browserTitle(tab: Pick<WorkspaceTab, 'kind' | 'title'> | null | undefined): string {
  const title = tab?.title?.trim()
  if (!tab || tab.kind === 'home' || !title) return APP_TITLE
  return `${title} — ${APP_TITLE}`
}
