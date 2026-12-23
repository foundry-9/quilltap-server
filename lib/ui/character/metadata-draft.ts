/**
 * The Metadata card's text: which keys of `metadata.json` it edits, reading
 * the JSON a person typed, and the key-level patch a save sends. Moved as it
 * was from `app/aurora/[id]/cards/MetadataCard.tsx` (5.0 port, L11), which
 * re-exports it; shared by both UIs.
 *
 * @module lib/ui/character/metadata-draft
 */

import { getErrorMessage } from '@/lib/error-utils'
import { PROGRESSIONS_METADATA_KEY } from '@/lib/progressions/schema'

type MetadataObject = Record<string, unknown>

function asObject(value: unknown): MetadataObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as MetadataObject) : {}
}

/** The keys this editor owns: everything but the reserved `progressions`. */
export function editableMetadata(metadata: unknown): MetadataObject {
  const { [PROGRESSIONS_METADATA_KEY]: _reserved, ...rest } = asObject(metadata)
  return rest
}

/**
 * Parse the editor's text into the object to store, or an error message.
 * Refuses anything but a JSON object, and the reserved key.
 */
export function parseMetadataDraft(text: string): { value: MetadataObject } | { error: string } {
  const trimmed = text.trim()
  if (trimmed === '') return { value: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    return { error: `That is not valid JSON: ${getErrorMessage(error)}` }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { error: 'metadata.json must be a JSON object — { "key": value, … }.' }
  }
  if (PROGRESSIONS_METADATA_KEY in parsed) {
    return { error: `"${PROGRESSIONS_METADATA_KEY}" is reserved; edit progressions on the Progressions card.` }
  }
  return { value: parsed as MetadataObject }
}

/** The key-level patch a save sends: set every edited key, unset the ones removed. */
export function metadataPatchForSave(
  edited: MetadataObject,
  openedKeys: readonly string[],
): { set: MetadataObject; unset: string[] } {
  return { set: { ...edited }, unset: openedKeys.filter((key) => !(key in edited)) }
}
