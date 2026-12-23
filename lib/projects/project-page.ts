/**
 * What the Prospero project list and a project's page share with neither UI's
 * framework: the rows they read, the header's draft and the body its save
 * sends, the settings' saves and the words said after each, the roster card's
 * filters, and which cards start open.
 *
 * Moved from `app/prospero/types.ts`, `app/prospero/[id]/types.ts`,
 * `app/prospero/hooks/useProjects.ts`, `app/prospero/[id]/hooks/` and
 * `app/prospero/[id]/components/` (5.0 port, L17). Browser-safe.
 *
 * @module lib/projects/project-page
 */

import type { ConciergeProvenance, ConciergeState } from '@/lib/concierge/chat-override'
import type { ConciergeModeReason } from '@/lib/schemas/chat.types'
import { compareTitles } from '@/lib/utils/title-sort'

// ----------------------------------------------------------------------------
// The list
// ----------------------------------------------------------------------------

/** A project as its card on the list shows it. */
export interface ProjectSummary {
  id: string
  name: string
  description?: string | null
  color?: string | null
  icon?: string | null
  /** An SVG glyph, drawn instead of `icon` wherever a picture can be. */
  iconSvg?: string | null
  chatCount: number
  fileCount: number
  characterCount: number
  createdAt: string
  updatedAt: string
}

/** A project as the list endpoint sends it, its counts still in `_count`. */
export type ProjectSummaryRow = ProjectSummary & { _count?: { chats: number; files: number; characters: number } }

/** The API returns `_count`; the cards want `chatCount` / `fileCount` / `characterCount`. */
export function withProjectCounts(rows: ProjectSummaryRow[]): ProjectSummary[] {
  return rows.map((p) => ({
    ...p,
    chatCount: p._count?.chats ?? 0,
    fileCount: p._count?.files ?? 0,
    characterCount: p._count?.characters ?? 0,
  }))
}

// ----------------------------------------------------------------------------
// One project
// ----------------------------------------------------------------------------

export interface ProjectCharacter {
  id: string
  name: string
  avatarUrl?: string | null
  defaultImageId?: string | null
  defaultImage?: {
    id: string
    filepath: string
    url?: string | null
  } | null
  tags?: string[]
  chatCount: number
}

export type BackgroundDisplayMode = 'latest_chat' | 'theme'

export interface Project {
  id: string
  name: string
  description?: string | null
  instructions?: string | null
  allowAnyCharacter: boolean
  defaultAgentModeEnabled?: boolean | null
  defaultAvatarGenerationEnabled?: boolean | null
  defaultImageProfileId?: string | null
  defaultRoleplayTemplateId?: string | null
  defaultAlertCharactersOfLanternImages?: boolean | null
  answerConfirmationOverride?: 'ON' | 'OFF' | null
  brahmaConnectionProfileId?: string | null
  webSearchProviderName?: string | null
  color?: string | null
  icon?: string | null
  /** An SVG glyph, drawn instead of `icon` wherever a picture can be. */
  iconSvg?: string | null
  characterRoster: ProjectCharacter[]
  defaultDisabledTools?: string[]
  defaultDisabledToolGroups?: string[]
  // Story backgrounds fields
  staticBackgroundImageId?: string | null
  storyBackgroundImageId?: string | null
  backgroundDisplayMode?: BackgroundDisplayMode
  createdAt: string
  updatedAt: string
}

/** What `PUT /api/v1/projects/[id]` is sent: only the fields being saved. */
export type ProjectPatch = Partial<Omit<Project, 'id' | 'characterRoster' | 'createdAt' | 'updatedAt'>>

/** The header's draft: the fields its Edit form saves. */
export interface HeaderDraft {
  name: string
  description: string
  /** The project's emoji icon. */
  icon: string
  /** The project's SVG glyph, drawn instead of `icon` wherever a picture can be. */
  iconSvg: string
}

/** The body of the header's save: a cleared field is sent as null. */
export const projectHeaderPatch = (draft: HeaderDraft): ProjectPatch => ({
  name: draft.name,
  description: draft.description || null,
  icon: draft.icon.trim() || null,
  iconSvg: draft.iconSvg.trim() || null,
})

// ----------------------------------------------------------------------------
// The settings, each saved as it is chosen
// ----------------------------------------------------------------------------

/** One setting's save: what is sent, and what is said when it lands and when it does not. */
export interface ProjectSettingSave {
  patch: ProjectPatch
  success: string | ((saved: Project) => string)
  failure: string
}

/** Pick one of three toast lines for a tri-state (inherit / on / off) setting. */
function triState<T>(value: T | null, inherit: string, on: string, off: string, isOn: (v: T) => boolean): string {
  if (value === null) return inherit
  return isOn(value) ? on : off
}

const BACKGROUND_MODE_LABELS: Record<BackgroundDisplayMode, string> = {
  theme: 'theme background',
  latest_chat: 'latest chat background',
}

export const PROJECT_SETTING_SAVES = {
  allowAnyCharacter: (allow: boolean): ProjectSettingSave => ({
    patch: { allowAnyCharacter: allow },
    success: (p) => p.allowAnyCharacter
      ? 'Every character may now use the project files and wardrobe'
      : 'Only roster characters may use the project files and wardrobe',
    failure: 'Failed to update setting',
  }),
  agentMode: (enabled: boolean | null): ProjectSettingSave => ({
    patch: { defaultAgentModeEnabled: enabled },
    success: triState(enabled, 'Agent mode set to inherit from global/character',
      'Agent mode enabled by default for project', 'Agent mode disabled by default for project', Boolean),
    failure: 'Failed to update agent mode',
  }),
  answerConfirmation: (value: 'ON' | 'OFF' | null): ProjectSettingSave => ({
    patch: { answerConfirmationOverride: value },
    success: triState(value, 'Answer confirmation set to inherit from global',
      'Answer confirmation enabled by default for project', 'Answer confirmation disabled by default for project',
      (v) => v === 'ON'),
    failure: 'Failed to update answer confirmation',
  }),
  brahmaConnectionProfile: (profileId: string | null): ProjectSettingSave => ({
    patch: { brahmaConnectionProfileId: profileId },
    success: profileId ? 'Inline Brahma engine set for project' : 'Inline Brahma engine set to inherit from global',
    failure: 'Failed to update the inline Brahma engine',
  }),
  webSearchProvider: (providerName: string | null): ProjectSettingSave => ({
    patch: { webSearchProviderName: providerName },
    success: providerName ? 'Web search provider set for project' : 'Web search provider set to inherit from global',
    failure: 'Failed to update the web search provider',
  }),
  avatarGeneration: (enabled: boolean | null): ProjectSettingSave => ({
    patch: { defaultAvatarGenerationEnabled: enabled },
    success: triState(enabled, 'Avatar generation set to inherit from global',
      'Avatar generation enabled by default for project', 'Avatar generation disabled by default for project', Boolean),
    failure: 'Failed to update avatar generation',
  }),
  defaultImageProfile: (profileId: string | null): ProjectSettingSave => ({
    patch: { defaultImageProfileId: profileId },
    success: profileId ? 'Default image profile set for project' : 'Image profile set to inherit from global',
    failure: 'Failed to update image profile',
  }),
  defaultRoleplayTemplate: (templateId: string | null): ProjectSettingSave => ({
    patch: { defaultRoleplayTemplateId: templateId },
    success: templateId ? 'Default roleplay template set for project' : 'Roleplay template set to inherit from global',
    failure: 'Failed to update roleplay template',
  }),
  alertCharactersOfLanternImages: (enabled: boolean | null): ProjectSettingSave => ({
    patch: { defaultAlertCharactersOfLanternImages: enabled },
    success: triState(enabled, 'Lantern image announcements set to inherit from global',
      'Lantern image announcements enabled by default for project',
      'Lantern image announcements disabled by default for project', Boolean),
    failure: 'Failed to update Lantern image announcement setting',
  }),
  backgroundDisplayMode: (mode: BackgroundDisplayMode): ProjectSettingSave => ({
    patch: { backgroundDisplayMode: mode },
    success: `Background set to ${BACKGROUND_MODE_LABELS[mode]}`,
    failure: 'Failed to update background mode',
  }),
} as const

/** The tools row's second line: how many tools and groups a new chat here starts without. */
export function disabledToolSummary(toolCount: number, groupCount: number): string {
  if (toolCount === 0 && groupCount === 0) {
    return 'All tools enabled'
  }
  const parts: string[] = []
  if (toolCount > 0) {
    parts.push(`${toolCount} tool${toolCount !== 1 ? 's' : ''} disabled`)
  }
  if (groupCount > 0) {
    parts.push(`${groupCount} group${groupCount !== 1 ? 's' : ''} disabled`)
  }
  return parts.join(', ')
}

// ----------------------------------------------------------------------------
// The roster card
// ----------------------------------------------------------------------------

type HidesByTags = (tagIds: string[]) => boolean

/** The roster as the card shows it: what quick-hide hides is left out, and a repeated id is shown once. */
export function visibleRoster(roster: readonly ProjectCharacter[], hides: HidesByTags): ProjectCharacter[] {
  const seen = new Set<string>()
  return roster.filter((char) => {
    if (!char.id || seen.has(char.id)) return false
    seen.add(char.id)
    return !hides(char.tags || [])
  })
}

/** Who the picker offers: not on the roster, not hidden, and matching what was typed, by name. */
export function rosterCandidates<C extends { id: string; name: string; title?: string | null; tags?: string[] }>(
  characters: readonly C[],
  roster: readonly ProjectCharacter[],
  search: string,
  hides: HidesByTags,
): C[] {
  const onRoster = new Set(roster.map((c) => c.id))
  const term = search.trim().toLowerCase()
  return characters
    .filter((c) => !onRoster.has(c.id))
    .filter((c) => !hides(c.tags || []))
    .filter((c) => !term || c.name.toLowerCase().includes(term) || (c.title ?? '').toLowerCase().includes(term))
    .sort((a, b) => compareTitles(a.name, b.name))
}

// ----------------------------------------------------------------------------
// Its chats
// ----------------------------------------------------------------------------

export interface ProjectChatParticipant {
  id: string
  name: string
  avatarUrl?: string | null
  defaultImage?: {
    id: string
    filepath: string
    url?: string | null
  } | null
  tags?: string[]
}

export interface ProjectChatTag {
  tag: {
    id: string
    name: string
  }
}

export interface ProjectChat {
  id: string
  title?: string | null
  messageCount: number
  participants: ProjectChatParticipant[]
  tags?: ProjectChatTag[]
  lastMessageAt?: string | null
  createdAt: string
  updatedAt: string
  storyBackground?: {
    id: string
    filepath: string
  } | null
  conciergeState?: ConciergeState
  conciergeSetBy?: ConciergeProvenance
  /** Why the chat is in its state; `null` for Moderated */
  conciergeReason?: ConciergeModeReason | null
  dangerCategories?: string[]
}

export interface ProjectChatsPagination {
  total: number
  offset: number
  limit: number
  hasMore: boolean
}

export interface ProjectChatsPage {
  chats?: ProjectChat[]
  pagination?: ProjectChatsPagination
}

export const PROJECT_CHATS_PAGE_SIZE = 20

/** Where the next page starts, or undefined after the last. */
export const nextProjectChatsOffset = (last: ProjectChatsPage, lastOffset: number): number | undefined =>
  last.pagination?.hasMore ? lastOffset + (last.chats?.length ?? 0) : undefined

/** Every tag quick-hide weighs for a chat: its own, and those of everyone in it. */
export function projectChatTagIds(chat: ProjectChat): string[] {
  const tagIds: string[] = (chat.tags || []).map((ct) => ct.tag.id)
  for (const participant of chat.participants) {
    if (participant.tags) {
      tagIds.push(...participant.tags)
    }
  }
  return tagIds
}

/** A project's chat as the shared chat card reads one. */
export function projectChatCard(chat: ProjectChat) {
  return {
    id: chat.id,
    title: chat.title || null,
    messageCount: chat.messageCount,
    participants: chat.participants,
    tags: chat.tags,
    lastMessageAt: chat.lastMessageAt || undefined,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    // Project is null since we're already in project context
    project: null,
    storyBackgroundUrl: chat.storyBackground?.filepath || null,
    conciergeState: chat.conciergeState,
    conciergeSetBy: chat.conciergeSetBy,
    conciergeReason: chat.conciergeReason,
    dangerCategories: chat.dangerCategories,
  }
}

// ----------------------------------------------------------------------------
// Which cards are open
// ----------------------------------------------------------------------------

export interface ProjectCardState {
  files: boolean
  characters: boolean
  settings: boolean
  modelBehavior: boolean
  imageGeneration: boolean
  documentStores: boolean
  scenarios: boolean
  wardrobe: boolean
  inventory: boolean
  atlas: boolean
  disguises: boolean
  history: boolean
}

/** Where the browser remembers that a project was visited: its cards start open the first time only. */
export const projectVisitedKey = (projectId: string): string => `quilltap_project_visited_${projectId}`

export function allProjectCards(expanded: boolean): ProjectCardState {
  return {
    files: expanded,
    characters: expanded,
    settings: expanded,
    modelBehavior: expanded,
    imageGeneration: expanded,
    documentStores: expanded,
    scenarios: expanded,
    wardrobe: expanded,
    inventory: expanded,
    atlas: expanded,
    disguises: expanded,
    history: expanded,
  }
}
