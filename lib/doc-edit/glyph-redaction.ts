/**
 * The glyph SVG, hidden from a model reading an item file whole.
 *
 * An Atlas entry's or Inventory object's glyph is display only: no SVG ever
 * reaches a model. The prompt sections and item tools leave it out by
 * construction; the document tools (`doc_read_file`, `doc_read_frontmatter`,
 * `doc_grep`) and the research kit's `find_documents` read the file's text,
 * so they pass it through {@link hideGlyphSvg} first. A Librarian edit
 * announcement's diff is read by characters too, so every doc tool builds it
 * through {@link glyphHiddenUnifiedDiff}; and every doc tool write puts back
 * a placeholder a model wrote as the glyph it stood for
 * ({@link restoreHiddenGlyphSvg}).
 *
 * The value is replaced in place and every line the SVG spanned is kept (a
 * continuation line becomes empty), so the line numbers a character reads
 * are the file's own and a line-addressed edit still lands where it means.
 * The emoji is left alone: it is what stands for the thing in text.
 *
 * Pure.
 *
 * @module doc-edit/glyph-redaction
 */

import { isAtlasEntryDocumentPath } from '@/lib/atlas/folders';
import { isInventoryItemDocumentPath } from '@/lib/inventory/folders';
import { escapeRegex } from '@/lib/utils/regex';
import { generateUnifiedDiff } from './unified-diff';

/** What a model reads where the SVG was. */
export const HIDDEN_GLYPH_SVG = '[an SVG glyph, not shown]';

/** A JSON `"svg": "…"` pair; a JSON string never spans lines. */
const JSON_SVG_RE = /("svg"\s*:\s*)"(?:[^"\\]|\\.)*"/g;

/** A frontmatter `svg:` key with a value to hide (not `null`, `~` or empty). */
const FRONTMATTER_SVG_RE = /^svg\s*:(.*)$/;

function hideFrontmatterSvg(content: string): string {
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return content;
  const close = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
  if (close < 0) return content;
  let changed = false;
  for (let i = 1; i < close; i++) {
    const match = FRONTMATTER_SVG_RE.exec(lines[i]);
    if (!match) continue;
    const value = match[1].trim();
    if (value === '' && !/^\s/.test(lines[i + 1] ?? '')) continue;
    if (value === 'null' || value === '~' || value === "''" || value === '""') continue;
    lines[i] = `svg: "${HIDDEN_GLYPH_SVG}"`;
    // A block or folded scalar, or a quoted string wrapped onto indented lines.
    for (let j = i + 1; j < close && (lines[j] === '' || /^\s/.test(lines[j])); j++) lines[j] = '';
    changed = true;
  }
  return changed ? lines.join('\n') : content;
}

/**
 * A file's text as a model may read it: an Atlas entry's or Inventory
 * object's glyph SVG replaced by {@link HIDDEN_GLYPH_SVG}, line for line.
 * Any other file is returned unchanged.
 */
export function hideGlyphSvg(relativePath: string, content: string): string {
  if (isInventoryItemDocumentPath(relativePath)) {
    return content.replace(JSON_SVG_RE, `$1"${HIDDEN_GLYPH_SVG}"`);
  }
  if (isAtlasEntryDocumentPath(relativePath)) return hideFrontmatterSvg(content);
  return content;
}

/** The original frontmatter lines of a file's `svg` value (the key line and its continuation). */
function frontmatterSvgLines(content: string): string[] | null {
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return null;
  const close = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
  for (let i = 1; i < close; i++) {
    if (!FRONTMATTER_SVG_RE.test(lines[i])) continue;
    let end = i + 1;
    while (end < close && (lines[end] === '' || /^\s/.test(lines[end]))) end++;
    while (end > i + 1 && lines[end - 1] === '') end--;
    return lines.slice(i, end);
  }
  return null;
}

/**
 * A write of an item file (whole, a frontmatter update, a text edit), with
 * the glyph SVG a model was shown as {@link HIDDEN_GLYPH_SVG} put back as the
 * file held it: a character that reads an Atlas entry and writes it back
 * keeps the glyph instead of storing the placeholder. Anything else is
 * returned unchanged.
 */
export function restoreHiddenGlyphSvg(relativePath: string, next: string, previous: string | null): string {
  if (previous === null || !next.includes(HIDDEN_GLYPH_SVG)) return next;
  if (isInventoryItemDocumentPath(relativePath)) {
    const original = new RegExp(JSON_SVG_RE.source).exec(previous);
    if (!original) return next;
    const placeholder = new RegExp(`("svg"\\s*:\\s*)"${escapeRegex(HIDDEN_GLYPH_SVG)}"`, 'g');
    const value = original[0].slice(original[1].length);
    return next.replace(placeholder, (_all, key: string) => `${key}${value}`);
  }
  if (isAtlasEntryDocumentPath(relativePath)) {
    const original = frontmatterSvgLines(previous);
    if (!original) return next;
    const placeholderLine = `svg: "${HIDDEN_GLYPH_SVG}"`;
    return next
      .split('\n')
      .flatMap((line) => (line.trim() === placeholderLine ? original : [line]))
      .join('\n');
  }
  return next;
}

/**
 * The unified diff of an edit as a character may read it (a Librarian edit
 * announcement): both sides pass through {@link hideGlyphSvg}, so an edit
 * near an item file's glyph never carries the SVG.
 */
export function glyphHiddenUnifiedDiff(relativePath: string, oldText: string, newText: string, displayTitle: string): string {
  return generateUnifiedDiff(hideGlyphSvg(relativePath, oldText), hideGlyphSvg(relativePath, newText), displayTitle);
}
