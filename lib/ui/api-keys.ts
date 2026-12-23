/**
 * The API key dialogs' shapes and rules: which providers may hold a key, the
 * steps of an export and an import, the passphrase rule and the wording of a
 * step. Pure; shared by the React dialogs (`components/settings/api-keys/`)
 * and the Angular ones (5.0 port).
 *
 * A key's secret is only ever in the "add" form's own state; nothing here
 * holds or returns one.
 *
 * @module lib/ui/api-keys
 */

import { providerAcceptsApiKey, type ApiKeyConfigRequirements } from '@/lib/llm/api-key-support'

// Duplicate handling options for import
export type DuplicateHandling = 'skip' | 'replace' | 'rename'

// Export dialog steps
export type ExportStep = 'passphrase' | 'exporting' | 'complete' | 'error'

// Import dialog steps
export type ImportStep =
  | 'file'
  | 'passphrase'
  | 'preview'
  | 'options'
  | 'importing'
  | 'complete'
  | 'error'

// Preview of a key to be imported
export interface ImportKeyPreview {
  provider: string
  label: string
  keyPreview: string
  isDuplicate: boolean
  existingId?: string
}

// Export file structure
export interface ExportFile {
  format: string
  version: number
  exportedAt: string
  keyCount: number
  encryption: {
    algorithm: string
    kdf: string
    kdfIterations: number
    salt: string
  }
  payload: {
    ciphertext: string
    iv: string
    authTag: string
  }
  signature: string
}

// Preview API response
export interface PreviewResponse {
  valid: boolean
  signatureValid: boolean
  keyCount: number
  keys: ImportKeyPreview[]
  duplicateCount: number
  error?: string
}

// Profile association result
export interface ProfileAssociation {
  profileId: string
  profileName: string
  profileType: 'connection' | 'image' | 'embedding'
  keyId: string
  keyLabel: string
}

// Import result from API
export interface ImportResult {
  imported: number
  skipped: number
  replaced: number
  errors: string[]
  associations?: ProfileAssociation[]
}

// Export dialog state
export interface ExportState {
  step: ExportStep
  passphrase: string
  passphraseConfirm: string
  exporting: boolean
  error: string | null
}

// Import dialog state
export interface ImportState {
  step: ImportStep
  selectedFile: File | null
  fileData: ExportFile | null
  passphrase: string
  keyPreviews: ImportKeyPreview[]
  signatureValid: boolean
  duplicateCount: number
  duplicateHandling: DuplicateHandling
  importing: boolean
  importResult: ImportResult | null
  error: string | null
}

export interface ProviderOption {
  value: string
  label: string
}

export interface KeyProviderRow {
  name: string
  displayName: string
  configRequirements?: ApiKeyConfigRequirements
}

/**
 * Offered on "may this provider hold a key?", not "must it?" — the two
 * answers differ for OpenAI-Compatible, whose hosted endpoints need a bearer
 * token its local ones have no use for, and asking the stricter question left
 * no way to create such a key at all (Bug 81).
 */
export function toKeyProviderOptions(rows: KeyProviderRow[]): ProviderOption[] {
  return rows
    .filter((p) => providerAcceptsApiKey(p.configRequirements))
    .map((p) => ({ value: p.name, label: p.displayName }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

export const MIN_PASSPHRASE_LENGTH = 8

export const INITIAL_EXPORT_STATE: ExportState = {
  step: 'passphrase',
  passphrase: '',
  passphraseConfirm: '',
  exporting: false,
  error: null,
}

/** What is wrong with the passphrase as typed so far; null while there is nothing to say. */
export function exportPassphraseError(state: Pick<ExportState, 'passphrase' | 'passphraseConfirm'>): string | null {
  if (!state.passphrase) return null
  if (state.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
  }
  if (state.passphraseConfirm && state.passphrase !== state.passphraseConfirm) {
    return 'Passphrases do not match'
  }
  return null
}

/** Whether the export may go ahead: long enough, and typed the same twice. */
export function exportPassphraseIsValid(state: Pick<ExportState, 'passphrase' | 'passphraseConfirm'>): boolean {
  return state.passphrase.length >= MIN_PASSPHRASE_LENGTH && state.passphrase === state.passphraseConfirm
}

export const INITIAL_IMPORT_STATE: ImportState = {
  step: 'file',
  selectedFile: null,
  fileData: null,
  passphrase: '',
  keyPreviews: [],
  signatureValid: true,
  duplicateCount: 0,
  duplicateHandling: 'skip',
  importing: false,
  importResult: null,
  error: null,
}

export const DUPLICATE_OPTIONS: Array<{ value: DuplicateHandling; label: string; description: string }> = [
  {
    value: 'skip',
    label: 'Skip duplicates',
    description: 'Do not import keys that already exist',
  },
  {
    value: 'replace',
    label: 'Replace existing',
    description: 'Update existing keys with imported values',
  },
  {
    value: 'rename',
    label: 'Import as new',
    description: 'Create new keys with modified labels',
  },
]

/** The import dialog's title at each step. */
export function importStepTitle(step: ImportStep): string {
  switch (step) {
    case 'file':
      return 'Import API Keys'
    case 'passphrase':
      return 'Enter Passphrase'
    case 'preview':
      return 'Review Keys'
    case 'options':
      return 'Import Options'
    case 'importing':
      return 'Importing...'
    case 'complete':
      return 'Import Complete'
    case 'error':
      return 'Import Failed'
    default:
      return 'Import API Keys'
  }
}
