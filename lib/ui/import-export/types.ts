/**
 * The export and import wizards' state, steps and labels, shared by the React
 * dialogs (`components/tools/import-export/`) and the Angular ones
 * (`web/src/app/surfaces/settings-data/`).
 */

import type {
  ExportEntityType,
  QuilltapExport,
  ConflictStrategy,
} from '@/lib/export/types'

// Extended import preview for UI (more detailed than lib version)
export interface ImportPreviewUI {
  manifest: {
    format: string
    version: string
    exportType: ExportEntityType
    createdAt: string
    appVersion: string
  }
  entities: Record<
    string,
    Array<{
      id: string
      name?: string
      title?: string
      exists: boolean
    }>
  >
}

// Extended import result for UI
export interface ImportResultUI {
  success: boolean
  imported: Record<string, number>
  skipped: Record<string, number>
  warnings: string[]
}

// Export dialog steps
export type ExportStep = 'type' | 'select' | 'options' | 'exporting' | 'complete' | 'error'

// Import dialog steps
export type ImportStep = 'file' | 'preview' | 'options' | 'importing' | 'complete' | 'error'

/** Whether an export type carries memories, and so has the options step. */
export const supportsMemories = (type: ExportEntityType | null): boolean =>
  type === 'characters' || type === 'chats'

/** The export wizard's steps, in order, for a type with an options step (characters, chats). */
export const EXPORT_STEPS_WITH_OPTIONS: ReadonlyArray<ExportStep> = ['type', 'select', 'options', 'exporting', 'complete']

/** The export wizard's steps, in order, for every other type. */
export const EXPORT_STEPS: ReadonlyArray<ExportStep> = ['type', 'select', 'exporting', 'complete']

/** The import wizard's steps, in order. */
export const IMPORT_STEPS: ReadonlyArray<ImportStep> = ['file', 'preview', 'options', 'importing', 'complete']

// Entity type labels for UI
export const ENTITY_TYPE_LABELS: Record<ExportEntityType, string> = {
  characters: 'Characters',
  chats: 'Chats',
  'roleplay-templates': 'Roleplay Templates',
  'prompt-templates': 'Prompt Templates',
  'connection-profiles': 'Connection Profiles',
  'image-profiles': 'Image Profiles',
  'embedding-profiles': 'Embedding Profiles',
  tags: 'Tags',
  projects: 'Projects',
  groups: 'Groups',
  'document-stores': 'Document Stores',
  files: 'Files',
  'provider-models': 'Provider Models',
  'plugin-configs': 'Plugin Settings',
  'instance-settings': 'Instance Settings',
}

// Available entity with optional memory count
export interface AvailableEntity {
  id: string
  name: string
  memoryCount?: number
}

// Export state
export interface ExportState {
  step: ExportStep
  entityType: ExportEntityType | null
  scope: 'all' | 'selected'
  selectedIds: string[]
  availableEntities: AvailableEntity[]
  loadingEntities: boolean
  includeMemories: boolean
  memoryCount: number
  /**
   * What the selected characters' vaults add to the bundle — photographs,
   * correspondence and the like now travel with the character. Null until the
   * options step has asked, and for every type but `characters`.
   */
  vaultPreview: VaultPreview | null
  exporting: boolean
  error: string | null
}

// Character vaults riding along in a `characters` export
export interface VaultPreview {
  stores: number
  documents: number
  blobs: number
  estimatedBytes: number
}

// Import state
export interface ImportState {
  step: ImportStep
  selectedFile: File | null
  exportData: QuilltapExport | null
  preview: ImportPreviewUI | null
  loadingPreview: boolean
  conflictStrategy: ConflictStrategy
  importMemories: boolean
  selectedEntityIds: Record<string, string[]>
  importing: boolean
  importResult: ImportResultUI | null
  error: string | null
}

/**
 * Entity types offered in the picker.
 *
 * This list must stay exhaustive over `ExportEntityType`. Every member the
 * writer supports belongs here — three types were once silently missing from
 * this array with no note saying why, and the result was a set of exports
 * nobody could reach from the UI. If a type is ever deliberately withheld,
 * leave it out *with a comment right here* explaining the reason.
 */
export const EXPORTABLE_TYPES: ExportEntityType[] = [
  'characters',
  'chats',
  'roleplay-templates',
  'prompt-templates',
  'connection-profiles',
  'image-profiles',
  'embedding-profiles',
  'tags',
  'projects',
  'groups',
  'document-stores',
  'files',
  'provider-models',
  'plugin-configs',
  'instance-settings',
]
