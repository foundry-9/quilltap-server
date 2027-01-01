/**
 * Avatar rolls service — the Aurora gallery's window onto the avatar
 * configuration cache.
 *
 * An **avatar roll** is one plate the house has already developed for a
 * character: the image the wardrobe avatar job stored for a particular
 * configuration of outfit, provider, profile and model. The cache
 * (`lib/image-gen/avatar-cache.ts`) looks those up by key so a character
 * putting the same coat back on costs nothing; this module looks them up by
 * *character*, so the operator can see the collection, promote a plate to the
 * character's portrait, copy one into the photo album, or throw one away.
 *
 * **A roll is a live link whose meta carries a `generationKey`** and whose
 * tags include the character (refactor 4.17 file identity spec, Phase 8: read
 * from `doc_mount_link_meta`, no longer from `files` rows). The key is
 * written by the avatar cache and by nothing else (the
 * `collapse-duplicate-avatar-rolls-v1` migration backfilled it onto every
 * pre-cache portrait), so "keyed and tagged with this character" is the whole
 * definition, with no path matching to drift. It has to be that way: rolls
 * predating the vault change live at `character-avatars/…` in a project mount,
 * newer ones at `images/history/…` in the character's own vault. A copy kept
 * in the album (`addLinkAt`, or a fresh album write) carries no key, so it is
 * not a roll; a roll is addressed by its own link id.
 *
 * One exception, from the backfill: a roll whose row recorded no link had its
 * meta written onto the link its alias named, and where that was its album
 * copy, the album copy *is* the roll (its own link is in `photos/`).
 *
 * Deleting a roll never takes an album photo with it. A roll the operator has
 * already kept is two links over one set of bytes, and only the roll's own
 * link is deleted (by its link id, through `deleteStoredFile`). See
 * {@link deleteAvatarRoll}.
 *
 * @module photos/avatar-rolls-service
 */

import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { logger } from '@/lib/logger';
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import type { getRepositories } from '@/lib/database/repositories';
import { readOr } from '@/lib/database/repositories/read-or';
import type { DocMountLinkMeta } from '@/lib/schemas/mount-index.types';
import { getPhotoLinkSummaryBySha256 } from './photo-link-summary';
import { isPhotosRelativePath } from './photos-paths';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';
import {
  findStoredFilesByLinkIds,
  storedFileNameOf,
  storedMimeTypeOf,
  type StoredFileRecord,
} from '@/lib/files/stored-file-records';
import { saveToCharacterGallery } from './character-gallery-service';
import type { GenerationModeration } from '@/lib/schemas/mount-index.types';
import { withGenerationModeration } from './uncensored-images';
import { deleteStoredFile, type WatchRemoval } from '@/lib/files/delete-stored-file';
import type { FileAssociation } from '@/lib/files/get-file-associations';
import { getErrorMessage } from '@/lib/error-utils';

const LOG_CONTEXT = 'photos.avatar-rolls';

/** A roll: its own link (with its content) and its meta, which carries the key. */
export interface AvatarRollRecord extends StoredFileRecord {
  meta: DocMountLinkMeta;
}

/** Where a link of a roll sits: enough to delete it, or to point a URL at it. */
interface RollLinkPlace {
  linkId: string;
  mountPointId: string;
  relativePath: string;
}

/** One developed plate, as the gallery renders it. */
export interface AvatarRollEntry {
  /**
   * The roll's own link id: its identity. What a chat binds, and what
   * promote, keep and delete send in the `[fileId]` path segment.
   */
  linkId: string;
  /**
   * The roll's own link when it holds the roll's bytes outside the album
   * (`character-avatars/…` or `images/history/…`). Null for a roll whose own
   * link is its album copy.
   */
  rollLinkId: string | null;
  /**
   * The link in *this* character's vault `photos/` folder, when the roll has
   * been copied into the album. Non-null means "already kept".
   */
  albumLinkId: string | null;
  fileName: string;
  /** URL the UI drops straight into `<img src>`. */
  url: string;
  /**
   * Where the bytes `url` serves sit: the store and path of the roll's own
   * link (its album copy for a roll that is one). The Library's Avatar Rolls
   * view addresses the roll's bytes and store actions by them.
   */
  mountPointId: string;
  relativePath: string;
  mimeType: string | null;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  createdAt: string;
  generationPrompt: string | null;
  generationModel: string | null;
  sha256: string;
  /** True when the character's portrait (`defaultImageId`) points at this roll. */
  isPortrait: boolean;
  /** How many of the character's chats are currently displaying this plate. */
  usedInChatCount: number;
  /**
   * Set when an uncensored profile drew these bytes (`findUncensoredBadges`,
   * by sha256); null otherwise. Drives the gallery's Uncensored badge.
   */
  generationModeration?: GenerationModeration | null;
}

export interface ListAvatarRollsInput {
  characterId: string;
  limit?: number;
  offset?: number;
  repos: ReturnType<typeof getRepositories>;
}

export interface ListAvatarRollsOutput {
  entries: AvatarRollEntry[];
  total: number;
  hasMore: boolean;
}

const DEFAULT_LIMIT = 60;
const MAX_LIMIT = 200;

/**
 * Every roll the cache holds for a character — live links whose meta carries
 * a key and the character's tag — newest first.
 */
export async function listAvatarRolls(
  input: ListAvatarRollsInput
): Promise<ListAvatarRollsOutput> {
  const { characterId, limit, offset, repos } = input;

  const character = await repos.characters.findByIdRaw(characterId);
  if (!character) {
    throw new Error(`Character not found: ${characterId}`);
  }

  const rolls = await findRollsForCharacter(characterId, repos);
  const effectiveLimit = Math.max(1, Math.min(limit ?? DEFAULT_LIMIT, MAX_LIMIT));
  const effectiveOffset = Math.max(0, offset ?? 0);
  const page = rolls.slice(effectiveOffset, effectiveOffset + effectiveLimit);

  const vault = await getCharacterVaultStore(characterId);
  // One pass over the character's chats builds the whole page's usage counts;
  // asking per roll would be one query per thumbnail.
  const chatUsage = await countChatAvatarUsage(characterId, repos);

  const entries: AvatarRollEntry[] = [];
  for (const roll of page) {
    const { rollLink, albumLink } = await classifyRollLinks(roll, vault?.mountPointId ?? null, repos);
    const displayLink: RollLinkPlace = rollLink ?? albumLink ?? ownPlace(roll);

    const refIds = rollRefIds(roll, rollLink);
    entries.push({
      linkId: roll.linkId,
      rollLinkId: rollLink?.linkId ?? null,
      albumLinkId: albumLink?.linkId ?? null,
      fileName: storedFileNameOf(roll.link),
      url: buildMountBlobUrl(displayLink.mountPointId, displayLink.relativePath),
      mountPointId: displayLink.mountPointId,
      relativePath: displayLink.relativePath,
      mimeType: storedMimeTypeOf(roll.link),
      fileSizeBytes: roll.link.fileSizeBytes,
      width: roll.meta.width ?? null,
      height: roll.meta.height ?? null,
      createdAt: String(roll.meta.createdAt),
      generationPrompt: roll.meta.generationPrompt ?? null,
      generationModel: roll.meta.generationModel ?? null,
      sha256: roll.link.sha256,
      isPortrait:
        (!!character.defaultImageId && refIds.includes(character.defaultImageId)) ||
        (!!albumLink && character.defaultImageId === albumLink.linkId),
      usedInChatCount: refIds.reduce((sum, id) => sum + (chatUsage.get(id) ?? 0), 0),
    });
  }

  logger.debug('[AvatarRolls] Listed rolls', {
    context: LOG_CONTEXT,
    characterId,
    total: rolls.length,
    page: entries.length,
  });

  return {
    entries: await withGenerationModeration(repos, entries),
    total: rolls.length,
    hasMore: effectiveOffset + page.length < rolls.length,
  };
}

export interface AvatarRollActionInput {
  characterId: string;
  /** The roll's link id (`AvatarRollEntry.linkId`). */
  linkId: string;
  repos: ReturnType<typeof getRepositories>;
}

/**
 * Copy a roll into the character's photo album, hard-linking the existing
 * bytes rather than re-encoding them. A roll already in the album is a no-op
 * that reports the link it already has, so the button is idempotent.
 */
export async function saveAvatarRollToAlbum(
  input: AvatarRollActionInput
): Promise<{ linkId: string; alreadyInAlbum: boolean }> {
  const { characterId, linkId, repos } = input;
  const roll = await requireRoll(characterId, linkId, repos);

  const vault = await getCharacterVaultStore(characterId);
  if (!vault) {
    throw new Error(`Character ${characterId} has no linked database-backed vault`);
  }

  const { albumLink } = await classifyRollLinks(roll, vault.mountPointId, repos);
  if (albumLink) {
    return { linkId: albumLink.linkId, alreadyInAlbum: true };
  }

  // The roll's bytes, read through its own link.
  const read = await readStoredFileBytes(roll.link);
  if (!read || read.bytes.length === 0) {
    throw new Error(`Avatar roll ${linkId} has empty bytes`);
  }
  const saved = await saveToCharacterGallery({
    characterId,
    data: read.bytes,
    filename: storedFileNameOf(roll.link),
    mimeType: storedMimeTypeOf(roll.link),
    repos,
  });
  logger.info('[AvatarRolls] Roll copied into the photo album', {
    context: LOG_CONTEXT,
    characterId,
    rollLinkId: linkId,
    linkId: saved.linkId,
  });
  return { linkId: saved.linkId, alreadyInAlbum: false };
}

/**
 * Make a roll the character's portrait.
 *
 * The roll is copied into the album first, and `defaultImageId` is pointed at
 * the *album* link rather than the roll's own: every avatar pointer is a
 * `doc_mount_file_links.id`, and the album's own delete path scrubs pointers
 * by link id.
 */
export async function setAvatarRollAsPortrait(
  input: AvatarRollActionInput
): Promise<{ linkId: string; addedToAlbum: boolean }> {
  const { characterId, repos } = input;
  const { linkId, alreadyInAlbum } = await saveAvatarRollToAlbum(input);

  const updated = await repos.characters.update(characterId, { defaultImageId: linkId });
  if (updated === null) throw new Error(`Character not found: ${characterId}`);

  logger.info('[AvatarRolls] Roll promoted to the character portrait', {
    context: LOG_CONTEXT,
    characterId,
    rollLinkId: input.linkId,
    linkId,
    addedToAlbum: !alreadyInAlbum,
  });

  return { linkId, addedToAlbum: !alreadyInAlbum };
}

export interface DeleteAvatarRollInput extends AvatarRollActionInput {
  /**
   * Take the roll out of what uses it first (a portrait, a per-chat override,
   * a message it is attached to). Without it, a roll in use is not deleted
   * and the answer carries `inUse`.
   */
  dissociate?: boolean;
  /** What closes the documents open on the picture (`DeleteStoredFileOptions.watchRemoval`). */
  watchRemoval?: WatchRemoval;
}

export interface DeleteAvatarRollOutput {
  deleted: boolean;
  /** True when the bytes went with the roll (no album copy was holding them). */
  blobRemoved: boolean;
  /** Chats whose `characterAvatars` entry was pointing at the deleted roll. */
  chatsScrubbed: number;
  /** True when the album still holds a copy of these bytes. */
  keptInAlbum: boolean;
  /** What still uses the roll, when it is in use and `dissociate` was not asked for: nothing was deleted. */
  inUse?: FileAssociation;
}

/**
 * Throw a roll away, through `deleteStoredFile` (refactor 4.17 file identity
 * spec §5.8), the one delete door.
 *
 * The door asks first what uses the roll's own link: a portrait, a per-chat
 * override, a message it is attached to. In use and not told to
 * `dissociate`, nothing is deleted and the uses come back as `inUse` (the
 * route answers `FILE_HAS_ASSOCIATIONS`). Otherwise the link goes,
 * its meta with it, and the bytes when no other link holds them. Only then are
 * those uses cleared and the chats whose seat shows the roll
 * (`chats.characterAvatars`, where the avatar job binds a roll) unbound: a
 * delete that fails leaves the roll showing where it was.
 *
 * An album copy is never a casualty. If the operator kept this plate in the
 * character's `photos/` folder, that link stays and the bytes stay with it.
 * A roll whose own link *is* the album copy (see the module note) keeps that
 * link, which simply stops being a roll: its meta loses the key. Either way
 * the picture is still in the album where they put it.
 *
 * The cache reads live links only, so the next time this configuration comes
 * round the house simply draws it again.
 */
export async function deleteAvatarRoll(
  input: DeleteAvatarRollInput
): Promise<DeleteAvatarRollOutput> {
  const { characterId, linkId, repos } = input;

  const roll = await findRoll(characterId, linkId, repos);
  if (!roll) {
    return { deleted: false, blobRemoved: false, chatsScrubbed: 0, keptInAlbum: false };
  }

  const vault = await getCharacterVaultStore(characterId);
  const { rollLink, albumLink } = await classifyRollLinks(roll, vault?.mountPointId ?? null, repos);

  if (rollLink) {
    let chatsScrubbed = 0;
    const result = await deleteStoredFile(
      rollLink.linkId,
      {
        dissociate: input.dissociate,
        watchRemoval: input.watchRemoval,
        afterRemove: async () => {
          chatsScrubbed = await scrubChatAvatars(characterId, [rollLink.linkId], repos);
        },
      },
      repos,
    );
    if (result.status === 'in-use') {
      logger.debug('[AvatarRolls] Roll in use; nothing deleted', {
        context: LOG_CONTEXT,
        characterId,
        linkId: roll.linkId,
        characters: result.associations.characters.length,
        messages: result.associations.messages.length,
      });
      return { deleted: false, blobRemoved: false, chatsScrubbed: 0, keptInAlbum: !!albumLink, inUse: result.associations };
    }
    if (result.status === 'not-found') {
      return { deleted: false, blobRemoved: false, chatsScrubbed: 0, keptInAlbum: !!albumLink };
    }
    const left = await readOr(null, () => repos.docMountFileLinks.count({ fileId: roll.link.fileId }), 'the roll is deleted; whether its bytes went is not claimed');
    const blobRemoved = left === 0;
    invalidateMountPoint(rollLink.mountPointId);
    logger.info('[AvatarRolls] Roll deleted', {
      context: LOG_CONTEXT,
      characterId,
      linkId: roll.linkId,
      keptInAlbum: !!albumLink,
      blobRemoved,
      chatsScrubbed,
      dissociated: result.dissociated,
    });
    return { deleted: true, blobRemoved, chatsScrubbed, keptInAlbum: !!albumLink };
  }

  // The roll is its album copy: the link stays and stops being a roll.
  const { linkId: _linkId, createdAt: _createdAt, updatedAt: _updatedAt, ...descriptive } = roll.meta;
  await guardStoreWriteById(roll.link.mountPointId, 'delete', { door: 'avatar-rolls.forgetRoll', relativePath: roll.link.relativePath });
  await repos.docMountLinkMeta.upsertLinkMeta(roll.linkId, { meta: { ...descriptive, generationKey: null } });
  logger.info('[AvatarRolls] Album copy that was the roll keeps its link and loses the key', {
    context: LOG_CONTEXT,
    characterId,
    linkId: roll.linkId,
  });
  return { deleted: true, blobRemoved: false, chatsScrubbed: 0, keptInAlbum: !!albumLink };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/**
 * This character's rolls, newest first: the live links tagged with its id
 * whose meta carries a `generationKey`. The key is written by the avatar
 * cache and by nothing else, so it is the membership test; the tag scopes it
 * to one character. A picture drawn while the character wore a disguise is
 * filed for the disguise's id (one of its subjects) and is left out.
 *
 * @throws when it cannot be read what the pictures are filed for: a disguised
 *   one would be listed as the character's own
 */
export async function findRollsForCharacter(
  characterId: string,
  repos: ReturnType<typeof getRepositories>
): Promise<AvatarRollRecord[]> {
  const [tagged, wornDisguiseIds] = await Promise.all([
    repos.docMountLinkMeta.findByTag(characterId),
    repos.disguiseTimeline.findDisguiseIdsWornBy(characterId),
  ]);
  const keyed = tagged.filter(isRollMeta);
  const worn = new Set(wornDisguiseIds);
  const subjects = worn.size > 0 && keyed.length > 0
    ? await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(keyed.map(meta => meta.linkId))
    : new Map<string, string[]>();
  const own = keyed.filter(meta => !(subjects.get(meta.linkId) ?? []).some(id => worn.has(id)));
  const metaById = new Map(own.map(meta => [meta.linkId, meta]));
  const rolls = (await findStoredFilesByLinkIds(own.map(meta => meta.linkId), repos))
    .map(record => ({ ...record, meta: metaById.get(record.linkId) as DocMountLinkMeta }))
    .sort((a, b) => String(b.meta.createdAt).localeCompare(String(a.meta.createdAt)));
  logger.debug('[AvatarRolls] Rolls read from link meta', {
    context: LOG_CONTEXT,
    characterId,
    tagged: tagged.length,
    keyed: keyed.length,
    disguised: keyed.length - own.length,
    rolls: rolls.length,
  });
  return rolls;
}

function isRollMeta(meta: DocMountLinkMeta): boolean {
  return !!meta.generationKey && meta.category === 'IMAGE';
}

/** Where the roll's own link sits. */
function ownPlace(roll: AvatarRollRecord): RollLinkPlace {
  return { linkId: roll.linkId, mountPointId: roll.link.mountPointId, relativePath: roll.link.relativePath };
}

/** The ids a pointer at this roll may hold: its own link (and the roll link, when they differ). */
function rollRefIds(roll: AvatarRollRecord, rollLink: RollLinkPlace | null): string[] {
  return Array.from(new Set([roll.linkId, rollLink?.linkId].filter((id): id is string => !!id)));
}

async function findRoll(
  characterId: string,
  linkId: string,
  repos: ReturnType<typeof getRepositories>
): Promise<AvatarRollRecord | null> {
  const [record] = await findStoredFilesByLinkIds([linkId], repos);
  const meta = record?.meta ?? null;
  const isRoll = !!meta && isRollMeta(meta) && meta.tags.includes(characterId);
  logger.debug('[AvatarRolls] Roll lookup', {
    context: LOG_CONTEXT,
    characterId,
    linkId,
    found: !!record,
    isRoll,
  });
  if (!record || !meta || !isRoll) {
    return null;
  }
  return { ...record, meta };
}

async function requireRoll(
  characterId: string,
  linkId: string,
  repos: ReturnType<typeof getRepositories>
): Promise<AvatarRollRecord> {
  const roll = await findRoll(characterId, linkId, repos);
  if (!roll) {
    throw new Error(`Avatar roll not found: ${linkId}`);
  }
  return roll;
}

/**
 * Split a roll's links into "the roll's own" and "the album copy".
 *
 * The roll's own link is its meta's link, unless that is a `photos/` path
 * (the backfill's album-copy roll, see the module note): then the roll has
 * no link of its own outside the album. The album copy is the link over the
 * same bytes in *this* character's vault `photos/` folder.
 */
async function classifyRollLinks(
  roll: AvatarRollRecord,
  vaultMountPointId: string | null,
  repos: ReturnType<typeof getRepositories>
): Promise<{ rollLink: RollLinkPlace | null; albumLink: RollLinkPlace | null }> {
  const own = ownPlace(roll);
  const ownIsAlbum = isPhotosRelativePath(own.relativePath);
  const rollLink = ownIsAlbum ? null : own;

  let albumLink: RollLinkPlace | null = null;
  if (vaultMountPointId) {
    if (ownIsAlbum && own.mountPointId === vaultMountPointId) {
      albumLink = own;
    } else {
      const summary = await getPhotoLinkSummaryBySha256(roll.link.sha256, repos);
      const kept = summary.linkers.find(l => l.isPhotoAlbum && l.mountPointId === vaultMountPointId);
      albumLink = kept ? { linkId: kept.linkId, mountPointId: kept.mountPointId, relativePath: kept.relativePath } : null;
    }
  }

  logger.debug('[AvatarRolls] Roll links classified', {
    context: LOG_CONTEXT,
    linkId: roll.linkId,
    rollLinkId: rollLink?.linkId ?? null,
    albumLinkId: albumLink?.linkId ?? null,
  });
  return { rollLink, albumLink };
}

/**
 * Bound image id (a link id) → number of the character's chats whose
 * `characterAvatars` entry names it. One read of the character's chats answers the whole page.
 */
async function countChatAvatarUsage(
  characterId: string,
  repos: ReturnType<typeof getRepositories>
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const chats = await repos.chats.findByCharacterId(characterId);
  for (const chat of chats) {
    const imageId = readBoundAvatarId(chat.characterAvatars, characterId);
    if (imageId) {
      counts.set(imageId, (counts.get(imageId) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Drop every `chats.characterAvatars[characterId]` entry pointing at a roll
 * that has just been deleted. Without this the Salon keeps rendering a
 * link id nothing backs until the next avatar job rebinds the seat.
 *
 * Best-effort: the roll is gone, so a second attempt would find none and never
 * come here. A chat that cannot be updated is logged and passed over.
 */
async function scrubChatAvatars(
  characterId: string,
  refIds: readonly string[],
  repos: ReturnType<typeof getRepositories>
): Promise<number> {
  let scrubbed = 0;
  const passOver = (chatId: string | null, error: unknown): void => {
    logger.warn('[AvatarRolls] Could not unbind a deleted roll from a chat', {
      context: LOG_CONTEXT, characterId, chatId, linkId: refIds[0], error: getErrorMessage(error),
    });
  };

  let chats: Awaited<ReturnType<typeof repos.chats.findByCharacterId>> = [];
  try {
    chats = await repos.chats.findByCharacterId(characterId);
  } catch (error) {
    passOver(null, error);
  }
  for (const chat of chats) {
    const bound = readBoundAvatarId(chat.characterAvatars, characterId);
    if (!bound || !refIds.includes(bound)) continue;

    const existing = chat.characterAvatars as Record<string, unknown>;
    const next: Record<string, unknown> = { ...existing };
    delete next[characterId];

    try {
      if ((await repos.chats.update(chat.id, { characterAvatars: next })) !== null) scrubbed += 1;
    } catch (error) {
      passOver(chat.id, error);
    }
  }

  return scrubbed;
}

/** The `imageId` a chat's `characterAvatars` binds for one character, if any. */
function readBoundAvatarId(
  characterAvatars: unknown,
  characterId: string
): string | null {
  if (!characterAvatars || typeof characterAvatars !== 'object') return null;
  const entry = (characterAvatars as Record<string, unknown>)[characterId];
  if (!entry || typeof entry !== 'object') return null;
  const imageId = (entry as { imageId?: unknown }).imageId;
  return typeof imageId === 'string' && imageId.length > 0 ? imageId : null;
}
