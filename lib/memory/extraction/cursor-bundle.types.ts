/**
 * The fields a chat's extraction cursors travel under in a bundle. Apart from
 * `cursor-bundle.ts`, which reads the database, so the export and backup types
 * that name them load in the browser.
 */

import type { ExtractionCursorPass } from '@/lib/schemas/memory-extraction-cursor.types'

/** The bundle field each pass's cursor travels under. */
export const BUNDLE_CURSOR_FIELDS = {
  'other-fold': 'otherExtractionWatermarkMessageId',
  'episode-fold': 'episodeExtractionWatermarkMessageId',
  turn: 'turnExtractionWatermarkMessageId',
} as const satisfies Record<ExtractionCursorPass, string>

export type BundleCursorField = (typeof BUNDLE_CURSOR_FIELDS)[ExtractionCursorPass]

/** The bundle fields, as they appear on an exported or backed-up chat. */
export type BundleCursorFields = Partial<Record<BundleCursorField, string | null>>
