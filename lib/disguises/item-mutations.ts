/**
 * Disguise mutations — the one way a disguise is created, edited, archived,
 * duplicated, filed, copied from a character or deleted. The routes call
 * these, so the name rule and the field cleaning live once:
 *
 *   - on one shelf a create or rename is refused (`NAME_TAKEN`, 409) when a
 *     live disguise there already has that name, case-insensitively;
 *     restoring an archived disguise into a clash is refused the same way.
 *     The check is a write guard, run inside the folder's write chain.
 *   - aliases are trimmed, de-duplicated case-insensitively and never repeat
 *     the name (`normalizeDisguiseAliases`).
 *   - an empty or whitespace-only text is no text: a field left empty stays
 *     empty (a disguise replaces every outward fact; nothing shows through).
 *
 * Deleting a disguise runs the registered deletion hooks
 * ({@link registerDisguiseDeletionHook}) with the deleted ids, so what is
 * kept elsewhere for a disguise (held mail) goes with it.
 *
 * Every mutation logs at `debug`; refusals at `info` with the code.
 *
 * Server-only.
 *
 * @module lib/disguises/item-mutations
 */

import { archivedPatch, foldItemName, nextCopyTitle } from '@/lib/mount-index/item-rules';
import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { processSingleton } from '@/lib/utils/process-singleton';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import {
  normalizeDisguiseAliases,
  type DisguiseCreateBody,
  type DisguisePhysicalPrompts,
  type DisguiseRecord,
  type DisguiseUpdateBody,
} from '@/lib/schemas/disguise.types';
import {
  DISGUISES_FOLDER_RULES,
  DisguiseFolderPathError,
  DisguiseNotInLocationError,
  isSameFolder,
} from '@/lib/disguises/folders';
import { moveItemsToFolderIn, type ItemFolderKind } from '@/lib/mount-index/item-folder-location';
import { DisguiseNameTakenError, DisguiseRefusal, DisguiseShapeError } from '@/lib/disguises/errors';
import type { DisguiseLocation, DisguiseWriteGuard } from '@/lib/disguises/location';
import { cleanupDisguiseImages } from '@/lib/disguises/item-images';
import { currentAge } from '@/lib/characters/birthday';
import { getMemoryTimeZone } from '@/lib/memory/time/calendar';
import type { Character } from '@/lib/schemas/character.types';

/** The Disguises' folder kind: its rules and its path error. */
export const DISGUISES_FOLDER_KIND: ItemFolderKind = {
  rules: DISGUISES_FOLDER_RULES,
  pathError: (message) => new DisguiseFolderPathError(message),
};

function refuse(error: DisguiseRefusal, meta: Record<string, unknown>): never {
  logger.info('[DisguiseMutations] Refused', { code: error.code, message: error.message, ...meta, context: 'disguises' });
  throw error;
}

function logOp(op: string, location: DisguiseLocation, meta: Record<string, unknown>): void {
  logger.debug(`[DisguiseMutations] ${op}`, {
    op,
    scope: location.scope,
    mountPointId: location.mountPointId,
    ...meta,
    context: 'disguises',
  });
}

/** Text fields: an empty or whitespace-only value is no value. */
function cleanText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.replace(/\s+$/, '');
  return trimmed.trim().length > 0 ? trimmed : null;
}

/** The image prompts with empty ones dropped. */
function cleanPrompts(prompts: DisguisePhysicalPrompts | null | undefined): DisguisePhysicalPrompts {
  const out: DisguisePhysicalPrompts = {};
  for (const [key, value] of Object.entries(prompts ?? {}) as Array<[keyof DisguisePhysicalPrompts, string | null | undefined]>) {
    const text = cleanText(value);
    if (text) out[key] = text;
  }
  return out;
}

/** Outfit references trimmed, empty dropped, de-duplicated case-insensitively. */
function cleanOutfit(refs: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of refs ?? []) {
    const ref = raw.trim();
    if (!ref || seen.has(ref.toLocaleLowerCase())) continue;
    seen.add(ref.toLocaleLowerCase());
    out.push(ref);
  }
  return out;
}

/**
 * A write guard refusing when a live disguise other than `selfId` already
 * holds `name` on this shelf. It runs inside the folder's write chain (the
 * location's `guard`), so two concurrent creates of one name cannot both
 * pass it.
 */
function nameFree(name: string, selfId: string | null, meta: Record<string, unknown>): DisguiseWriteGuard {
  const key = foldItemName(name);
  return (records) => {
    const clash = records.find((d) => !d.archivedAt && d.id !== selfId && foldItemName(d.name) === key);
    if (clash) refuse(new DisguiseNameTakenError(name.trim(), clash.id), meta);
  };
}

// ============================================================================
// Create
// ============================================================================

export interface CreateDisguiseOptions {
  /** Keep an existing disguise's identity and history (transfers). */
  preserve?: Pick<DisguiseRecord, 'id' | 'createdAt' | 'updatedAt'> & Partial<Pick<DisguiseRecord, 'archivedAt' | 'imageFileId'>>;
}

/** Create a disguise on a shelf. */
export async function createDisguise(
  location: DisguiseLocation,
  body: DisguiseCreateBody,
  opts: CreateDisguiseOptions = {},
): Promise<DisguiseRecord> {
  const name = body.name.trim();
  const meta = { scope: location.scope, mountPointId: location.mountPointId, op: 'create', name };
  if (!name) refuse(new DisguiseShapeError('A disguise needs a name'), meta);
  const guard = opts.preserve?.archivedAt ? undefined : nameFree(name, null, meta);
  const now = new Date().toISOString();
  const record: DisguiseRecord = {
    id: opts.preserve?.id ?? randomUUID(),
    name,
    aliases: normalizeDisguiseAliases(name, body.aliases),
    pronouns: body.pronouns ?? null,
    age: body.age ?? null,
    physicalPrompts: cleanPrompts(body.physicalPrompts),
    humanoid: body.humanoid ?? true,
    outfit: cleanOutfit(body.outfit),
    imageFileId: opts.preserve?.imageFileId ?? null,
    metadata: body.metadata ?? {},
    archivedAt: opts.preserve?.archivedAt ?? null,
    createdAt: opts.preserve?.createdAt ?? now,
    updatedAt: opts.preserve?.updatedAt ?? now,
    identity: cleanText(body.identity),
    description: cleanText(body.description),
    physicalDescription: cleanText(body.physicalDescription),
    wearerNotes: cleanText(body.wearerNotes),
    folder: body.folder ? await location.resolveFolder(body.folder) : '',
  };
  const stored = await location.create(record, { guard });
  logOp('Created disguise', location, { disguiseId: stored.id, aliases: stored.aliases.length, folder: stored.folder });
  return stored;
}

// ============================================================================
// Update / archive
// ============================================================================

/** Patch a disguise on its shelf. A rename (or restore) into a live name is `NAME_TAKEN`. */
export async function updateDisguise(
  location: DisguiseLocation,
  current: DisguiseRecord,
  body: DisguiseUpdateBody,
): Promise<DisguiseRecord | null> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, disguiseId: current.id, op: 'update' };
  const { archived, folder, ...fields } = body;
  const patch: Partial<DisguiseRecord> = {};
  if (fields.name !== undefined) {
    const name = fields.name.trim();
    if (!name) refuse(new DisguiseShapeError('A disguise needs a name'), meta);
    patch.name = name;
  }
  const nextName = patch.name ?? current.name;
  if (fields.aliases !== undefined || patch.name !== undefined) {
    patch.aliases = normalizeDisguiseAliases(nextName, fields.aliases ?? current.aliases);
  }
  if (fields.pronouns !== undefined) patch.pronouns = fields.pronouns ?? null;
  if (fields.age !== undefined) patch.age = fields.age ?? null;
  if (fields.physicalPrompts !== undefined) patch.physicalPrompts = cleanPrompts(fields.physicalPrompts);
  if (fields.humanoid !== undefined) patch.humanoid = fields.humanoid;
  if (fields.outfit !== undefined) patch.outfit = cleanOutfit(fields.outfit);
  if (fields.metadata !== undefined) patch.metadata = fields.metadata;
  if (fields.identity !== undefined) patch.identity = cleanText(fields.identity);
  if (fields.description !== undefined) patch.description = cleanText(fields.description);
  if (fields.physicalDescription !== undefined) patch.physicalDescription = cleanText(fields.physicalDescription);
  if (fields.wearerNotes !== undefined) patch.wearerNotes = cleanText(fields.wearerNotes);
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
  logOp('Updated disguise', location, { disguiseId: current.id, fields: Object.keys(patch), found: updated !== null });
  return updated;
}

/** Archive or restore a disguise. Restoring into a live name is `NAME_TAKEN`. */
export function setDisguiseArchived(
  location: DisguiseLocation,
  current: DisguiseRecord,
  archived: boolean,
): Promise<DisguiseRecord | null> {
  return updateDisguise(location, current, { archived });
}

// ============================================================================
// Delete, and what goes with it
// ============================================================================

/**
 * Something kept elsewhere for a disguise that must go when the disguise
 * does (held mail). Called with the ids actually deleted; a hook that throws
 * is logged and does not stop the others.
 */
export type DisguiseDeletionHook = (disguiseIds: readonly string[]) => Promise<void> | void;

const deletionHooks = processSingleton('disguises.deletion-hooks', () => new Set<DisguiseDeletionHook>());

/** Register a deletion hook; returns its unregister. Registering the same function twice is one hook. */
export function registerDisguiseDeletionHook(hook: DisguiseDeletionHook): () => void {
  deletionHooks.add(hook);
  logger.debug('[DisguiseMutations] Deletion hook registered', { hooks: deletionHooks.size, context: 'disguises' });
  return () => {
    deletionHooks.delete(hook);
  };
}

async function runDeletionHooks(disguiseIds: readonly string[]): Promise<void> {
  if (disguiseIds.length === 0 || deletionHooks.size === 0) return;
  for (const hook of Array.from(deletionHooks)) {
    try {
      await hook(disguiseIds);
    } catch (error) {
      logger.warn('[DisguiseMutations] A deletion hook failed; the disguise is deleted all the same', {
        disguiseIds,
        error: getErrorMessage(error),
        context: 'disguises',
      });
    }
  }
}

/** Delete a disguise and its portraits, then run the deletion hooks. */
export async function deleteDisguise(
  repos: RepositoryContainer,
  location: DisguiseLocation,
  current: DisguiseRecord,
): Promise<{ deleted: boolean }> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, disguiseId: current.id, op: 'delete' };
  await location.writableMountPointId();
  const deleted = await location.delete([current.id]);
  if (deleted.length > 0) {
    await cleanupDisguiseImages(repos, current.id, '[DisguiseMutations]', meta);
    await runDeletionHooks(deleted);
  }
  logOp('Deleted disguise', location, { disguiseId: current.id, deleted: deleted.length > 0, hooks: deletionHooks.size });
  return { deleted: deleted.length > 0 };
}

// ============================================================================
// Copies and filing
// ============================================================================

/** The record a copy writes: a new id and timestamps, nothing archived, no portrait. */
function copyRecord(source: DisguiseRecord, folder: string, name?: string): DisguiseRecord {
  const now = new Date().toISOString();
  return {
    ...source,
    id: randomUUID(),
    folder,
    ...(name !== undefined && { name, aliases: normalizeDisguiseAliases(name, source.aliases) }),
    archivedAt: null,
    imageFileId: null,
    createdAt: now,
    updatedAt: now,
    fileStem: undefined,
  };
}

/** Duplicate one disguise beside itself, named `(copy)`. */
export async function duplicateDisguise(location: DisguiseLocation, current: DisguiseRecord): Promise<DisguiseRecord> {
  const names = (await location.readDisguises(true)).map((r) => r.name);
  const copy = copyRecord(current, current.folder ?? '', nextCopyTitle(current.name, names));
  const stored = await location.create(copy);
  logOp('Duplicated disguise', location, { disguiseId: current.id, copyId: stored.id });
  return stored;
}

/** File several disguises of this shelf into one folder (one projection). */
export function moveDisguisesToFolder(
  location: DisguiseLocation,
  disguiseIds: readonly string[],
  folder: string,
): Promise<DisguiseRecord[]> {
  return moveItemsToFolderIn(DISGUISES_FOLDER_KIND, location, disguiseIds, folder);
}

/**
 * Copy several disguises of this shelf into one folder. A copy on the same
 * shelf cannot keep its name (the name rule), so each is named `(copy)`.
 */
export async function copyDisguisesToFolder(
  location: DisguiseLocation,
  disguiseIds: readonly string[],
  folder: string,
): Promise<DisguiseRecord[]> {
  const target = await location.resolveFolder(folder);
  const all = await location.readDisguises(true);
  const records = new Map(all.map((r) => [r.id, r]));
  const uniqueIds = Array.from(new Set(disguiseIds));
  const missing = uniqueIds.filter((id) => !records.has(id));
  if (missing.length > 0) throw new DisguiseNotInLocationError(missing);
  const names = all.map((r) => r.name);
  const copies: DisguiseRecord[] = [];
  for (const id of uniqueIds) {
    const source = records.get(id) as DisguiseRecord;
    const name = nextCopyTitle(source.name, names);
    names.push(name);
    copies.push(await location.create(copyRecord(source, target, name)));
  }
  logOp('Copied disguises to folder', location, { folder: target, count: copies.length });
  return copies;
}

// ============================================================================
// Copy from a character
// ============================================================================

/** The outward fields of a character a disguise can be filled from. */
export type DisguiseSourceCharacter = Pick<
  Character,
  'id' | 'name' | 'aliases' | 'pronouns' | 'birthday' | 'identity' | 'description' | 'physicalDescription'
>;

/**
 * The create body a character's outward fields make: name (or the one
 * given), aliases, pronouns, age today from the birthday on the instance
 * calendar, identity, description, the full physical description and its five
 * prompts, and `humanoid`. A one-time copy: nothing links the disguise to the
 * character afterwards. Pure but for the clock.
 */
export function disguiseBodyFromCharacter(
  character: DisguiseSourceCharacter,
  opts: { name?: string; folder?: string; nowMs?: number; timeZone?: string } = {},
): DisguiseCreateBody {
  const name = (opts.name ?? character.name).trim();
  const physical = character.physicalDescription ?? null;
  return {
    name,
    aliases: normalizeDisguiseAliases(name, character.aliases ?? []),
    pronouns: character.pronouns ?? null,
    age: currentAge(character.birthday, opts.nowMs ?? Date.now(), opts.timeZone ?? getMemoryTimeZone()),
    physicalPrompts: cleanPrompts({
      headAndShoulders: physical?.headAndShouldersPrompt ?? null,
      short: physical?.shortPrompt ?? null,
      medium: physical?.mediumPrompt ?? null,
      long: physical?.longPrompt ?? null,
      complete: physical?.completePrompt ?? null,
    }),
    humanoid: physical?.humanoid !== false,
    outfit: [],
    metadata: {},
    identity: cleanText(character.identity),
    description: cleanText(character.description),
    physicalDescription: cleanText(physical?.fullDescription),
    wearerNotes: null,
    ...(opts.folder !== undefined && { folder: opts.folder }),
  };
}

/**
 * Make a new disguise on a shelf from a real character's outward fields
 * ({@link disguiseBodyFromCharacter}). Null when the character is not found
 * (or not `userId`'s). The new disguise's name obeys the shelf's name rule.
 */
export async function copyDisguiseFromCharacter(
  repos: Pick<RepositoryContainer, 'characters'>,
  location: DisguiseLocation,
  params: { characterId: string; userId: string; name?: string; folder?: string },
): Promise<DisguiseRecord | null> {
  const character = await repos.characters.findById(params.characterId);
  if (!character || (character.userId && character.userId !== params.userId)) {
    logOp('Copy from character: no such character', location, { characterId: params.characterId });
    return null;
  }
  const body = disguiseBodyFromCharacter(character, { name: params.name, folder: params.folder });
  const stored = await createDisguise(location, body);
  logOp('Copied disguise from character', location, {
    disguiseId: stored.id,
    characterId: character.id,
    renamed: stored.name !== character.name,
  });
  return stored;
}
