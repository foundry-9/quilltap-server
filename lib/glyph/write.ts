/**
 * The write-side door for glyph SVGs: {@link sanitizeGlyphSvg} with the
 * logging every write path owes (debug when it cleans a glyph, warn when it
 * refuses or drops one).
 *
 * Every surface that stores a glyph SVG — tags, groups, projects, Atlas
 * entries, Inventory objects, and the import of any of them — calls one of
 * these two rather than the bare sanitiser.
 *
 * Server-only (it logs).
 *
 * @module lib/glyph/write
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { GlyphSvgError, glyphSvgBytes, glyphSvgForRead, sanitizeGlyphSvg } from './svg';

/** Which thing a glyph belongs to, for the log line. */
export interface GlyphWriteContext {
  /** `tag`, `group`, `project`, `atlas`, `inventory`, or an import's own label. */
  surface: string;
  /** The thing's id, when it has one yet. */
  id?: string | null;
}

/**
 * Clean a glyph SVG on its way to storage. `undefined` passes through (the
 * field was not in the write); empty is `null`. Throws {@link GlyphSvgError}
 * (a 400 at the route) for markup that is not an `<svg>` or is over the cap
 * once cleaned.
 */
export function sanitizeGlyphSvgForWrite(
  input: string | null | undefined,
  context: GlyphWriteContext,
): string | null | undefined {
  if (input === undefined) return undefined;
  try {
    const cleaned = sanitizeGlyphSvg(input);
    if (cleaned !== null) {
      logger.debug('[Glyph] Sanitised a glyph SVG', {
        surface: context.surface,
        id: context.id ?? undefined,
        bytesBefore: glyphSvgBytes(input ?? ''),
        bytesAfter: glyphSvgBytes(cleaned),
      });
    }
    return cleaned;
  } catch (error) {
    if (error instanceof GlyphSvgError) {
      logger.warn('[Glyph] Refused a glyph SVG', {
        surface: context.surface,
        id: context.id ?? undefined,
        bytes: glyphSvgBytes(input ?? ''),
        reason: error.message,
      });
    }
    throw error;
  }
}

/**
 * Clean a glyph SVG from an untrusted file (an import): one that cannot be
 * cleaned is dropped with a warning (`null`) rather than failing the import.
 */
export function sanitizeGlyphSvgOrDrop(
  input: unknown,
  context: GlyphWriteContext,
): string | null {
  if (input == null) return null;
  if (typeof input !== 'string') {
    logger.warn('[Glyph] Dropped a glyph SVG that is not text', { surface: context.surface, id: context.id ?? undefined });
    return null;
  }
  try {
    return sanitizeGlyphSvgForWrite(input, context) ?? null;
  } catch (error) {
    logger.warn('[Glyph] Dropped a glyph SVG that could not be cleaned', {
      surface: context.surface,
      id: context.id ?? undefined,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * A stored record (a `properties.json`, an Atlas file's frontmatter, an
 * Inventory file) with its glyph SVG field as a reader should take it: an
 * over-cap SVG — a file edited by hand, past the write-time cap — is treated
 * as absent (logged at debug) so the record still parses. Returns the record
 * unchanged when the field is within the cap or not there.
 */
export function withReadableGlyphSvg<T>(record: T, key: string, context: GlyphWriteContext): T {
  if (!record || typeof record !== 'object') return record;
  const value = (record as Record<string, unknown>)[key];
  if (typeof value !== 'string' || glyphSvgForRead(value) !== null || value.trim().length === 0) return record;
  logger.debug('[Glyph] Stored glyph SVG is over the cap; treated as absent', {
    surface: context.surface,
    id: context.id ?? undefined,
    bytes: glyphSvgBytes(value),
  });
  return { ...(record as Record<string, unknown>), [key]: null } as T;
}
