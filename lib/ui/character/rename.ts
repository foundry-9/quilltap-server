/**
 * The rename tool's shapes: the extra pairs a person adds, the
 * `?action=rename` body and its answer. Moved as they were from
 * `components/characters/RenameReplaceTab.tsx` (5.0 port, L11), which imports
 * them; shared by both UIs.
 *
 * @module lib/ui/character/rename
 */

export interface ReplacementPair {
  id: string
  oldValue: string
  newValue: string
  caseSensitive: boolean
}

export interface ReplacementResult {
  field: string
  location: string
  oldText: string
  newText: string
  context?: string
}

export interface RenameSummary {
  characterFields: number
  physicalDescriptions: number
  memories: number
  chatTitles: number
  chatMessages: number
  total: number
}

export interface RenamePreviewResponse {
  characterId: string
  characterName: string
  dryRun: boolean
  replacements: ReplacementResult[]
  summary: RenameSummary
  errors?: string[]
}

export interface RenameReplacementBody {
  oldValue: string
  newValue: string
  caseSensitive: boolean
}

export interface RenameRequestBody {
  dryRun: boolean
  additionalReplacements: RenameReplacementBody[]
  primaryRename?: RenameReplacementBody
}
