/**
 * Project Detail Page Types
 *
 * Shared types for the project detail page components.
 */

import type { ConciergeProvenance, ConciergeState } from '@/lib/concierge/chat-override'
import type { ConciergeModeReason } from '@/lib/schemas/chat.types'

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

export interface ProjectFile {
  id: string
  originalFilename: string
  mimeType: string
  size: number
  category: string
  createdAt: string
  /**
   * Set when the file comes from the project's linked Scriptorium store
   * instead of the legacy files table. Thumbnails and preview URLs for
   * these files go through the mount-point blob endpoint rather than
   * /api/v1/files/{id}.
   */
  mountPointId?: string
  relativePath?: string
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

/** The header's draft: the fields its Edit form saves. */
export interface HeaderDraft {
  name: string
  description: string
  /** The project's emoji icon. */
  icon: string
  /** The project's SVG glyph, drawn instead of `icon` wherever a picture can be. */
  iconSvg: string
}

export type TabType = 'chats' | 'files' | 'characters' | 'settings'
