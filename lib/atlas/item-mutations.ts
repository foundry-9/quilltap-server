/**
 * Atlas mutations — the one way an Atlas entry is created, edited, archived,
 * duplicated, filed, copied or deleted. The routes call these, so the name
 * rule and the alias normalisation live once:
 *
 *   - within one tier a create or rename is refused (`NAME_TAKEN`, 409) when a
 *     non-archived entry there already has that canonical name,
 *     case-insensitively; restoring an archived entry into a clash is refused
 *     the same way. Alias overlaps are never refused (matching resolves them).
 *   - aliases are trimmed, de-duplicated case-insensitively and never repeat
 *     the name (`normalizeAtlasAliases`).
 *
 * Every mutation logs at `debug`; refusals at `info` with the code.
 *
 * Server-only.
 *
 * @module lib/atlas/item-mutations
 */

import { archivedPatch, foldItemName, nextCopyTitle } from '@/lib/mount-index/item-rules';
import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import {
  normalizeAtlasAliases,
  type AtlasCreateBody,
  type AtlasRecord,
  type AtlasUpdateBody,
} from '@/lib/schemas/atlas.types';
import {
  ATLAS_FOLDER_RULES,
  AtlasEntryNotInLocationError,
  AtlasFolderPathError,
  isSameFolder,
} from '@/lib/atlas/folders';
import { moveItemsToFolderIn, type ItemFolderKind } from '@/lib/mount-index/item-folder-location';
import { AtlasNameTakenError, AtlasRefusal, AtlasShapeError } from '@/lib/atlas/errors';
import type { AtlasLocation, AtlasWriteGuard } from '@/lib/atlas/location';
import { cleanupAtlasEntryImages } from '@/lib/atlas/item-images';
import { sanitizeGlyphSvgForWrite } from '@/lib/glyph/write';

/** The Atlas's folder kind: its rules and its path error. */
export const ATLAS_FOLDER_KIND: ItemFolderKind = {
  rules: ATLAS_FOLDER_RULES,
  pathError: (message) => new AtlasFolderPathError(message),
};

function refuse(error: AtlasRefusal, meta: Record<string, unknown>): never {
  logger.info('[AtlasMutations] Refused', { code: error.code, message: error.message, ...meta, context: 'atlas' });
  throw error;
}

function logOp(op: string, location: AtlasLocation, meta: Record<string, unknown>): void {
  logger.debug(`[AtlasMutations] ${op}`, {
    op,
    scope: location.scope,
    mountPointId: location.mountPointId,
    ...meta,
    context: 'atlas',
  });
}

/** Text fields: an empty or whitespace-only value is no value. */
/** An entry's emoji as stored: trimmed, empty is none. */
function cleanEmoji(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** An entry's glyph SVG as stored: cleaned (a 400 when it will not do), empty is none. */
function cleanSvg(value: string | null | undefined, id: string | null): string | null {
  return sanitizeGlyphSvgForWrite(value ?? null, { surface: 'atlas', id }) ?? null;
}

/**
 * A record about to be written somewhere new (a duplicate, a copy, a
 * transfer) with its glyph SVG cleaned again: it may have come from a file
 * edited by hand. One that will not clean is dropped with a warning rather
 * than refusing the copy.
 */
export function withCleanAtlasGlyph<R extends Pick<AtlasRecord, 'id' | 'svg'>>(record: R): R {
  if (!record.svg) return record;
  try {
    return { ...record, svg: cleanSvg(record.svg, record.id) };
  } catch (error) {
    logger.warn('[AtlasMutations] Dropped a glyph SVG that would not clean on copy', {
      entryId: record.id,
      error: getErrorMessage(error),
    });
    return { ...record, svg: null };
  }
}

function cleanText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.replace(/\s+$/, '');
  return trimmed.trim().length > 0 ? trimmed : null;
}

/**
 * A write guard refusing when a live entry other than `selfId` already holds
 * `name` in this tier. It runs inside the folder's write chain (the
 * location's `guard`), so two concurrent creates of one name cannot both
 * pass it.
 */
function nameFree(name: string, selfId: string | null, meta: Record<string, unknown>): AtlasWriteGuard {
  const key = foldItemName(name);
  return (records) => {
    const clash = records.find((entry) => !entry.archivedAt && entry.id !== selfId && foldItemName(entry.name) === key);
    if (clash) refuse(new AtlasNameTakenError(name.trim(), clash.id), meta);
  };
}

// ============================================================================
// Create
// ============================================================================

export interface CreateAtlasEntryOptions {
  /** Keep an existing entry's identity and history (transfers). */
  preserve?: Pick<AtlasRecord, 'id' | 'createdAt' | 'updatedAt'> & Partial<Pick<AtlasRecord, 'archivedAt' | 'imageFileId'>>;
  /** File the new entry archived (a lorebook entry that was disabled). An archived entry holds no name, so the name rule does not run. */
  archived?: boolean;
}

/** The record a create writes, and the guard that holds its name (none when it is filed archived). */
async function newEntryRecord(
  location: AtlasLocation,
  body: AtlasCreateBody,
  opts: CreateAtlasEntryOptions,
  meta: Record<string, unknown>,
  resolveFolder: (folder: string) => Promise<string> = (folder) => location.resolveFolder(folder),
): Promise<{ record: AtlasRecord; guard: AtlasWriteGuard | undefined }> {
  const name = body.name.trim();
  if (!name) refuse(new AtlasShapeError('An entry needs a name'), meta);
  const now = new Date().toISOString();
  const archivedAt = opts.preserve?.archivedAt ?? (opts.archived ? now : null);
  const record: AtlasRecord = {
    id: opts.preserve?.id ?? randomUUID(),
    name,
    aliases: normalizeAtlasAliases(name, body.aliases),
    alwaysOn: body.alwaysOn === true,
    graphicPrompt: cleanText(body.graphicPrompt),
    knowledge: cleanText(body.knowledge),
    imageFileId: opts.preserve?.imageFileId ?? null,
    emoji: cleanEmoji(body.emoji),
    svg: cleanSvg(body.svg, opts.preserve?.id ?? null),
    metadata: body.metadata ?? {},
    folder: body.folder ? await resolveFolder(body.folder) : '',
    archivedAt,
    createdAt: opts.preserve?.createdAt ?? now,
    updatedAt: opts.preserve?.updatedAt ?? now,
  };
  return { record, guard: archivedAt ? undefined : nameFree(name, null, meta) };
}

/** Create an entry at a location. */
export async function createAtlasEntry(
  location: AtlasLocation,
  body: AtlasCreateBody,
  opts: CreateAtlasEntryOptions = {},
): Promise<AtlasRecord> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, op: 'create', name: body.name.trim() };
  const { record, guard } = await newEntryRecord(location, body, opts, meta);
  const stored = await location.create(record, { guard });
  logOp('Created entry', location, { entryId: stored.id, aliases: stored.aliases.length, folder: stored.folder });
  return stored;
}

/** One entry of a batch create. */
export interface AtlasEntryCreate {
  body: AtlasCreateBody;
  /** File it archived. */
  archived?: boolean;
}

/** What a batch create landed, and which bodies were refused (by index) with the refusal. */
export interface CreateAtlasEntriesResult {
  created: AtlasRecord[];
  refused: Array<{ index: number; error: AtlasRefusal }>;
}

/**
 * Create several entries at a location in one write (an import). Each is held
 * to the same rules as {@link createAtlasEntry}; one refused (`NAME_TAKEN`,
 * or a shape refusal) is returned beside its index and the rest still land.
 */
export async function createAtlasEntries(
  location: AtlasLocation,
  items: readonly AtlasEntryCreate[],
): Promise<CreateAtlasEntriesResult> {
  const refused: CreateAtlasEntriesResult['refused'] = [];
  const prepared: Array<{ index: number; record: AtlasRecord; guard: AtlasWriteGuard | undefined }> = [];
  // One folder lookup per distinct folder, not one per entry.
  const folders = new Map<string, Promise<string>>();
  const resolveFolder = (folder: string) => {
    if (!folders.has(folder)) folders.set(folder, location.resolveFolder(folder));
    return folders.get(folder) as Promise<string>;
  };
  for (const [index, item] of items.entries()) {
    const meta = { scope: location.scope, mountPointId: location.mountPointId, op: 'create-many', name: item.body.name.trim(), index };
    try {
      prepared.push({ index, ...(await newEntryRecord(location, item.body, { archived: item.archived }, meta, resolveFolder)) });
    } catch (error) {
      if (!(error instanceof AtlasRefusal)) throw error;
      refused.push({ index, error });
    }
  }
  const result = await location.createMany(prepared.map(({ record, guard }) => ({ record, guard })));
  for (const { index, error } of result.refused) {
    if (!(error instanceof AtlasRefusal)) throw error;
    refused.push({ index: prepared[index].index, error });
  }
  refused.sort((a, b) => a.index - b.index);
  logOp('Created entries', location, { count: result.created.length, refused: refused.length });
  return { created: result.created, refused };
}

// ============================================================================
// Update / archive
// ============================================================================

/** Patch an entry at its location. A rename (or restore) into a live name is `NAME_TAKEN`. */
export async function updateAtlasEntry(
  location: AtlasLocation,
  current: AtlasRecord,
  body: AtlasUpdateBody,
): Promise<AtlasRecord | null> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, entryId: current.id, op: 'update' };
  const { archived, folder, ...fields } = body;
  const patch: Partial<AtlasRecord> = {};
  if (fields.name !== undefined) {
    const name = fields.name.trim();
    if (!name) refuse(new AtlasShapeError('An entry needs a name'), meta);
    patch.name = name;
  }
  const nextName = patch.name ?? current.name;
  if (fields.aliases !== undefined || patch.name !== undefined) {
    patch.aliases = normalizeAtlasAliases(nextName, fields.aliases ?? current.aliases);
  }
  if (fields.alwaysOn !== undefined) patch.alwaysOn = fields.alwaysOn;
  if (fields.graphicPrompt !== undefined) patch.graphicPrompt = cleanText(fields.graphicPrompt);
  if (fields.knowledge !== undefined) patch.knowledge = cleanText(fields.knowledge);
  if (fields.emoji !== undefined) patch.emoji = cleanEmoji(fields.emoji);
  if (fields.svg !== undefined) patch.svg = cleanSvg(fields.svg, current.id);
  if (fields.metadata !== undefined) patch.metadata = fields.metadata;
  if (body.imageFileId !== undefined) patch.imageFileId = body.imageFileId;
  if (folder !== undefined && !isSameFolder(folder, current.folder)) patch.folder = await location.resolveFolder(folder);
  if (archived !== undefined) {
    const stamp = archivedPatch(current.archivedAt, archived, new Date().toISOString());
    if (stamp) patch.archivedAt = stamp.archivedAt;
  }

  const liveAfter = !(patch.archivedAt !== undefined ? patch.archivedAt : current.archivedAt);
  const renamed = patch.name !== undefined && foldItemName(patch.name) !== foldItemName(current.name);
  const restored = patch.archivedAt === null && !!current.archivedAt;
  const guard = liveAfter && (renamed || restored) ? nameFree(nextName, current.id, meta) : undefined;

  const updated = await location.update(current.id, patch, { guard });
  logOp('Updated entry', location, { entryId: current.id, fields: Object.keys(patch), found: updated !== null });
  return updated;
}

// ============================================================================
// Delete
// ============================================================================

/** Delete an entry and its pictures. */
export async function deleteAtlasEntry(
  repos: RepositoryContainer,
  location: AtlasLocation,
  current: AtlasRecord,
): Promise<{ deleted: boolean }> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, entryId: current.id, op: 'delete' };
  await location.assertDeletable([current.id]);
  const deleted = await location.delete([current.id]);
  if (deleted.length > 0) await cleanupAtlasEntryImages(repos, current.id, '[AtlasMutations]', meta);
  logOp('Deleted entry', location, { entryId: current.id, deleted: deleted.length > 0 });
  return { deleted: deleted.length > 0 };
}

// ============================================================================
// Copies and filing
// ============================================================================

/** The record a copy writes: a new id and timestamps, nothing archived, no picture. */
function copyRecord(source: AtlasRecord, folder: string, name?: string): AtlasRecord {
  const now = new Date().toISOString();
  return withCleanAtlasGlyph({
    ...source,
    id: randomUUID(),
    folder,
    ...(name !== undefined && { name, aliases: normalizeAtlasAliases(name, source.aliases) }),
    archivedAt: null,
    imageFileId: null,
    createdAt: now,
    updatedAt: now,
    fileStem: undefined,
  });
}

/** Duplicate one entry beside itself, named `(copy)`. */
export async function duplicateAtlasEntry(location: AtlasLocation, current: AtlasRecord): Promise<AtlasRecord> {
  const names = (await location.readEntries(true)).map((r) => r.name);
  const copy = copyRecord(current, current.folder ?? '', nextCopyTitle(current.name, names));
  const stored = await location.create(copy);
  logOp('Duplicated entry', location, { entryId: current.id, copyId: stored.id });
  return stored;
}

/** File several entries of this location into one folder (one projection). */
export function moveAtlasEntriesToFolder(
  location: AtlasLocation,
  entryIds: readonly string[],
  folder: string,
): Promise<AtlasRecord[]> {
  return moveItemsToFolderIn(ATLAS_FOLDER_KIND, location, entryIds, folder);
}

/**
 * Copy several entries of this location into one folder. A copy in the same
 * tier cannot keep its name (the name rule), so each is named `(copy)`.
 */
export async function copyAtlasEntriesToFolder(
  location: AtlasLocation,
  entryIds: readonly string[],
  folder: string,
): Promise<AtlasRecord[]> {
  const target = await location.resolveFolder(folder);
  const all = await location.readEntries(true);
  const records = new Map(all.map((r) => [r.id, r]));
  const uniqueIds = Array.from(new Set(entryIds));
  const missing = uniqueIds.filter((id) => !records.has(id));
  if (missing.length > 0) throw new AtlasEntryNotInLocationError(missing);
  const names = all.map((r) => r.name);
  const copies: AtlasRecord[] = [];
  for (const id of uniqueIds) {
    const source = records.get(id) as AtlasRecord;
    const name = nextCopyTitle(source.name, names);
    names.push(name);
    copies.push(await location.create(copyRecord(source, target, name)));
  }
  logOp('Copied entries to folder', location, { folder: target, count: copies.length });
  return copies;
}
