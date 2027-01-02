/**
 * The restore wizard's state and steps, used by
 * `web/src/app/surfaces/settings-data/`.
 */

import type { BackupUnreadPart, RestoreSummary } from '@/lib/backup/types'

export type RestoreStep = 'source' | 'preview' | 'mode' | 'progress'
export type RestoreMode = 'replace' | 'import'

export interface RestorePreview {
  characters: number
  personas: number
  chats: number
  messages: number
  tags: number
  files: number
  memories: number
  /** Plugins the backup holds; a restore does not install them. */
  npmPluginNames?: string[]
  /** What the backup says it could not carry whole. */
  warnings?: string[]
  /** The parts of its instance the backup could not read: replacing needs their loss accepted. */
  unread?: BackupUnreadPart[]
  /** The version that made the backup, when it is newer than this one: it cannot replace what is here. */
  newerVersion?: string
}

export interface RestoreState {
  step: RestoreStep
  selectedFile: File | null
  preview: RestorePreview | null
  loadingPreview: boolean
  restoreMode: RestoreMode
  confirmReplace: boolean
  /** Replace mode, with a backup missing parts: their loss is accepted. */
  confirmMissing: boolean
  /** Replace mode: spare archived-character bundles from the pre-restore wipe. */
  keepArchiveBundles: boolean
  restoring: boolean
  restoreSummary: RestoreSummary | null
  error: string | null
  uploadId: string | null
  uploadProgress: number
  uploading: boolean
}

/** The wizard as it opens: import beside the existing data, archived-character bundles spared. */
export const INITIAL_RESTORE_STATE: RestoreState = {
  step: 'source',
  selectedFile: null,
  preview: null,
  loadingPreview: false,
  restoreMode: 'import',
  confirmReplace: false,
  confirmMissing: false,
  keepArchiveBundles: true,
  restoring: false,
  restoreSummary: null,
  error: null,
  uploadId: null,
  uploadProgress: 0,
  uploading: false,
}

/** The restore wizard's steps, in order. */
export const RESTORE_STEPS: ReadonlyArray<RestoreStep> = ['source', 'preview', 'mode', 'progress']
