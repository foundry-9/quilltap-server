/**
 * Glyph SVGs on the way in from an import — a write from an untrusted file.
 *
 * Every glyph SVG an import brings (a tag's style, a group's or project's
 * icon, an Atlas entry's or Inventory object's file) goes through
 * `sanitizeGlyphSvg`. One that cleans is stored clean; one that will not (not
 * an `<svg>`, or over the cap once cleaned) is dropped with a warning rather
 * than failing the import.
 *
 * @module import/quilltap-import/import-glyphs
 */

import { sanitizeGlyphSvgOrDrop } from '@/lib/glyph/write';
import { isAtlasEntryDocumentPath } from '@/lib/atlas/folders';
import { parseAtlasEntryFile } from '@/lib/atlas/vault-readers';
import { serializeAtlasRecord } from '@/lib/atlas/vault-writes';
import { isInventoryItemDocumentPath } from '@/lib/inventory/folders';
import { parseJsonOr } from '@/lib/utils/safe-json';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * `record` with the glyph SVG under `key` cleaned, or dropped (`null`) with a
 * warning naming `label` when it will not clean. Unchanged when the field is
 * absent or empty.
 */
export function withImportedGlyph<T extends object>(
  record: T,
  key: string,
  context: { surface: string; id?: string | null; label: string },
  warnings: string[],
): T {
  const value = (record as Record<string, unknown>)[key];
  if (value === undefined || value === null || value === '') return record;
  const cleaned = sanitizeGlyphSvgOrDrop(value, { surface: `import:${context.surface}`, id: context.id });
  if (cleaned === null) warnings.push(`The SVG icon of ${context.label} could not be cleaned and was left out.`);
  return { ...record, [key]: cleaned };
}

/**
 * A tag as imported: its style's SVG cleaned or dropped. The legacy
 * `tagStyles` instance setting carries the same style shape and passes each
 * entry through here too.
 */
export function withImportedTagGlyph<T extends { visualStyle?: unknown }>(
  tag: T,
  label: string,
  warnings: string[],
): T {
  const style = tag.visualStyle;
  if (!style || typeof style !== 'object') return tag;
  return { ...tag, visualStyle: withImportedGlyph(style, 'svg', { surface: 'tag', label }, warnings) };
}

/**
 * An imported document's content with any glyph SVG in an Atlas entry or an
 * Inventory object file cleaned (or dropped). Any other document, and an item
 * file without an SVG, is returned as it came.
 */
export function withImportedItemFileGlyph(relativePath: string, content: string, warnings: string[]): string {
  if (isInventoryItemDocumentPath(relativePath)) {
    const raw = parseJsonOr<Record<string, unknown> | null>(content, null, isPlainObject);
    if (!raw) return content;
    if (raw.svg === undefined || raw.svg === null || raw.svg === '') return content;
    const label = `the Inventory object "${String(raw.title || raw.name || relativePath)}"`;
    const next = withImportedGlyph(raw, 'svg', { surface: 'inventory', id: String(raw.id ?? ''), label }, warnings);
    return next.svg === raw.svg ? content : `${JSON.stringify(next, null, 2)}\n`;
  }
  if (isAtlasEntryDocumentPath(relativePath)) {
    const record = parseAtlasEntryFile({ relativePath, content }, { quiet: true });
    if (!record?.svg) return content;
    const label = `the Atlas entry "${record.name}"`;
    const next = withImportedGlyph(record, 'svg', { surface: 'atlas', id: record.id, label }, warnings);
    return next.svg === record.svg ? content : serializeAtlasRecord(next);
  }
  return content;
}
