/**
 * A file attached to a chat that its project already has: what the server says
 * of the clash and what may be done about it. Shared by the React and the
 * Angular dialog.
 *
 * @module lib/ui/file-conflict
 */

/**
 * Information about a file conflict
 */
export interface FileConflictInfo {
  conflictType: 'filename' | 'content' | 'both'
  existingFile: {
    id: string
    filename: string
    size: number
    createdAt: string
    sha256: string
  }
  newFile: {
    filename: string
    size: number
    sha256: string
  }
}

/**
 * Resolution options for duplicate conflicts
 */
export type ConflictResolution = 'replace' | 'keepBoth' | 'skip'

/**
 * Get user-friendly conflict description
 */
export function getConflictDescription(conflictType: 'filename' | 'content' | 'both'): string {
  switch (conflictType) {
    case 'filename':
      return 'A file with this name already exists in the project.'
    case 'content':
      return 'This exact file already exists in the project (with a different name).'
    case 'both':
      return 'This exact file already exists with the same name.'
  }
}
