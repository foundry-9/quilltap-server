/**
 * Disguise readers — parsing a tier's `Disguises/**\/*.md` files into
 * records, the body's four fixed sections, and the predicate pair that says
 * which files are disguises.
 *
 * A file is a disguise when it sits under `Disguises/` (not `images/`), its
 * YAML frontmatter parses, carries a UUID-shaped `id` and a usable `name`, and
 * its fields validate ({@link parseDisguiseFile}). Anything else — a note, a
 * half-written file, a picture — is skipped and never swept by a projection:
 * {@link isDisguiseDocument} answers false for it.
 *
 * The body is split on a line that is exactly `## ` plus one of the four
 * headings of {@link DISGUISE_BODY_SECTIONS} (ASCII case folded). Text before
 * the first recognised heading is the identity, so a file of plain prose
 * still works. A section's text is trimmed of leading blank lines and
 * trailing whitespace; an empty one is `null`. Identity is the frontmatter
 * `id`, never the path.
 *
 * Server-only (reads the store); the pure helpers are safe anywhere.
 *
 * @module lib/disguises/vault-readers
 */

import { chooseIdWinners, foldItemName } from '@/lib/mount-index/item-rules';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountDocumentWithLink as DocMountDocument } from '@/lib/database/repositories/doc-mount-documents.repository';
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import {
  DISGUISES_FOLDER,
  folderOfDisguisePath,
  isDisguiseDocumentPath,
  joinFolder,
} from '@/lib/disguises/folders';
import { sanitizeFileName } from '@/lib/mount-index/sanitize-file-name';
import {
  DISGUISE_BODY_SECTIONS,
  DISGUISE_FRONTMATTER_KEYS,
  DisguiseEntrySchema,
  normalizeDisguiseAliases,
  type DisguiseBodyField,
  type DisguiseRecord,
} from '@/lib/schemas/disguise.types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FRONTMATTER_KEYS = new Set(DISGUISE_FRONTMATTER_KEYS);

export { isDisguiseDocumentPath };

/** ASCII case fold: what a heading line is compared under. */
function foldAscii(text: string): string {
  return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** `## <heading>` (folded) → the field it opens. */
const HEADING_FIELDS = new Map<string, DisguiseBodyField>(
  DISGUISE_BODY_SECTIONS.map((section) => [foldAscii(`## ${section.heading}`), section.field]),
);

/** The file name (under `Disguises/`) a record is projected to. */
export function disguiseFileNameFor(record: Pick<DisguiseRecord, 'id' | 'name' | 'folder' | 'fileStem'>): string {
  const stem = record.name?.trim() || record.fileStem || `disguise-${record.id.slice(0, 8)}`;
  return joinFolder(record.folder ?? '', `${sanitizeFileName(stem)}.md`);
}

/** A section's text: leading blank lines and trailing whitespace trimmed; empty is null. */
function sectionText(lines: readonly string[]): string | null {
  const trimmed = lines.join('\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Split a disguise file's body into its four sections. A line that is exactly
 * `## ` plus a known heading (ASCII case folded; trailing whitespace ignored)
 * opens that section; text before the first one is the identity. A heading
 * that appears twice has its texts joined by a blank line. Pure.
 */
export function parseDisguiseBody(body: string): Record<DisguiseBodyField, string | null> {
  const buckets = new Map<DisguiseBodyField, string[][]>();
  let current: DisguiseBodyField = 'identity';
  let lines: string[] = [];
  const flush = () => {
    const list = buckets.get(current) ?? [];
    list.push(lines);
    buckets.set(current, list);
  };
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const field = HEADING_FIELDS.get(foldAscii(line.replace(/\s+$/, '')));
    if (field) {
      flush();
      current = field;
      lines = [];
      continue;
    }
    lines.push(line);
  }
  flush();
  const out = {} as Record<DisguiseBodyField, string | null>;
  for (const { field } of DISGUISE_BODY_SECTIONS) {
    const texts = (buckets.get(field) ?? []).map(sectionText).filter((t): t is string => t !== null);
    out[field] = texts.length > 0 ? texts.join('\n\n') : null;
  }
  return out;
}

/**
 * The body a record serialises to: the four sections in fixed order, each as
 * `## <heading>` and its text, empty ones omitted. Pure.
 */
export function serializeDisguiseBody(record: Partial<Record<DisguiseBodyField, string | null>>): string {
  const parts: string[] = [];
  for (const { field, heading } of DISGUISE_BODY_SECTIONS) {
    const text = record[field]?.replace(/\s+$/, '') ?? '';
    if (!text.trim()) continue;
    parts.push(`## ${heading}\n\n${text}\n`);
  }
  return parts.join('\n');
}

interface ParseOptions {
  /** No logging — the predicate asks quietly. */
  quiet?: boolean;
}

/**
 * Parse one `Disguises/` document into a record, or null when it is not a
 * disguise. Unknown frontmatter keys are dropped with a `warn` (they will be
 * gone after the next projection); free-form data lives under `metadata`. A
 * `folder` key is ignored — the path wins. Missing timestamps fall back to the
 * document's.
 */
export function parseDisguiseFile(
  doc: Pick<DocMountDocument, 'relativePath' | 'content'> &
    Partial<Pick<DocMountDocument, 'mountPointId' | 'createdAt' | 'updatedAt'>>,
  opts: ParseOptions = {},
): DisguiseRecord | null {
  const warn = (message: string, meta: Record<string, unknown> = {}) => {
    if (!opts.quiet) {
      logger.warn(message, {
        mountPointId: doc.mountPointId,
        relativePath: doc.relativePath,
        context: 'disguises',
        ...meta,
      });
    }
  };

  if (!isDisguiseDocumentPath(doc.relativePath)) return null;
  const content = (doc.content ?? '').replace(/\r\n/g, '\n');
  const parsed = parseFrontmatter(content);
  const raw = parsed.data;
  // No frontmatter, or no UUID id: a note, not a disguise. Quietly skipped.
  if (!raw || typeof raw.id !== 'string' || !UUID_RE.test(raw.id)) return null;

  const cleaned: Record<string, unknown> = {};
  const unknownKeys: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (FRONTMATTER_KEYS.has(key)) cleaned[key] = value;
    else if (key !== 'folder') unknownKeys.push(key);
  }
  if (unknownKeys.length > 0) {
    warn('Disguise carries frontmatter keys outside metadata; dropped', { disguiseId: raw.id, keys: unknownKeys });
  }
  // YAML may read a bare timestamp as a Date; the schema wants ISO strings.
  for (const key of ['createdAt', 'updatedAt', 'archivedAt']) {
    if (cleaned[key] instanceof Date) cleaned[key] = (cleaned[key] as Date).toISOString();
  }
  cleaned.createdAt ??= toIso(doc.createdAt);
  cleaned.updatedAt ??= toIso(doc.updatedAt) ?? cleaned.createdAt;
  cleaned.createdAt ??= new Date(0).toISOString();
  cleaned.updatedAt ??= cleaned.createdAt;
  if (typeof cleaned.name === 'string' && Array.isArray(cleaned.aliases)) {
    cleaned.aliases = normalizeDisguiseAliases(cleaned.name, cleaned.aliases as string[]);
  }
  Object.assign(cleaned, parseDisguiseBody(content.slice(parsed.bodyStartOffset)));

  const result = DisguiseEntrySchema.omit({ folder: true }).safeParse(cleaned);
  if (!result.success) {
    warn('Disguise failed validation; skipped', {
      disguiseId: raw.id,
      issues: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    });
    return null;
  }
  const fileName = doc.relativePath.slice(doc.relativePath.lastIndexOf('/') + 1);
  return {
    ...result.data,
    folder: folderOfDisguisePath(doc.relativePath),
    fileStem: fileName.replace(/\.md$/i, ''),
  };
}

function toIso(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * True for a document the Disguises own: a disguise path whose content parses
 * into a disguise. The projection sweeps only these, so a note kept under
 * `Disguises/` is never deleted by a disguise write.
 */
export function isDisguiseDocument(doc: { relativePath: string; content?: string | null }): boolean {
  return parseDisguiseFile({ relativePath: doc.relativePath, content: doc.content ?? '' }, { quiet: true }) !== null;
}

/** True when a disguise file carries its own UUID `id` in frontmatter (every disguise does). */
export function hasStableDisguiseId(content: string | null | undefined): boolean {
  const id = parseFrontmatter((content ?? '').replace(/\r\n/g, '\n')).data?.id;
  return typeof id === 'string' && UUID_RE.test(id);
}

/**
 * One read of a mount's `Disguises/`: every record (any depth, archived
 * included, sorted by path), the files skipped because an earlier one claims
 * the same id, and the paths the Disguises own — what a projection may sweep.
 */
export interface DisguiseFolderScan {
  records: DisguiseRecord[];
  /** Files that parse as disguises but lose to another file claiming the same id. Never swept. */
  duplicatePaths: Set<string>;
  /** The files that became {@link DisguiseFolderScan.records}: the only ones a projection may sweep. */
  ownedPaths: Set<string>;
  /** Each record's file, by id. */
  pathById: Map<string, string>;
}

/** Every disguise record in a mount's `Disguises/`. */
export async function readDisguiseRecords(mountPointId: string): Promise<DisguiseRecord[]> {
  return (await scanDisguiseFolder(mountPointId)).records;
}

/**
 * Read and parse a mount's `Disguises/` once. Two files claiming one id: the
 * one at the disguise's own name wins (the newest of several at their own
 * names), failing that the first by path (`chooseIdWinners`); the rest are
 * skipped and left alone. Two disguises sharing a name (a document-layer
 * write can make them) are both kept, and a `warn` is logged.
 */
export async function scanDisguiseFolder(mountPointId: string): Promise<DisguiseFolderScan> {
  const docs = await getRepositories().docMountDocuments.findManyByMountPointsInFolder(
    [mountPointId],
    DISGUISES_FOLDER,
    '.md',
    { recursive: true },
  );
  const disguiseDocs = docs
    .filter((doc) => isDisguiseDocumentPath(doc.relativePath))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const parsed: Array<{ path: string; record: DisguiseRecord }> = [];
  for (const doc of disguiseDocs) {
    const record = parseDisguiseFile(doc);
    if (record) parsed.push({ path: doc.relativePath, record });
  }
  const winnerPath = chooseIdWinners(parsed, (record) => `${DISGUISES_FOLDER}/${disguiseFileNameFor(record)}`);
  const records: DisguiseRecord[] = [];
  const duplicatePaths = new Set<string>();
  const ownedPaths = new Set<string>();
  const pathById = new Map<string, string>();
  const liveNames = new Map<string, string>();
  for (const { path, record } of parsed) {
    if (winnerPath.get(record.id) !== path) {
      logger.warn('Two disguise files claim one id; this one is skipped and left alone', {
        mountPointId,
        relativePath: path,
        keptPath: winnerPath.get(record.id),
        disguiseId: record.id,
        context: 'disguises',
      });
      duplicatePaths.add(path);
      continue;
    }
    records.push(record);
    ownedPaths.add(path);
    pathById.set(record.id, path);
    if (!record.archivedAt) {
      const key = foldItemName(record.name);
      const first = liveNames.get(key);
      if (first) {
        logger.warn('Two live disguises on one shelf share a name', {
          mountPointId,
          name: record.name,
          keptPath: first,
          relativePath: path,
          context: 'disguises',
        });
      } else {
        liveNames.set(key, path);
      }
    }
  }
  logger.debug('Disguises folder read', {
    mountPointId,
    documentCount: docs.length,
    disguiseCount: records.length,
    duplicateCount: duplicatePaths.size,
    op: 'read',
    context: 'disguises',
  });
  return { records, duplicatePaths, ownedPaths, pathById };
}
