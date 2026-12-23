/**
 * Project Detail Page Types
 *
 * Shared types for the project detail page components.
 */

export type {
  BackgroundDisplayMode,
  HeaderDraft,
  Project,
  ProjectCharacter,
  ProjectChat,
  ProjectChatParticipant,
  ProjectChatTag,
} from '@/lib/projects/project-page'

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

export type TabType = 'chats' | 'files' | 'characters' | 'settings'
