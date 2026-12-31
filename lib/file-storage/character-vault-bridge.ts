/**
 * Character Vault Bridge
 *
 * The character analog to `project-store-bridge.ts`. When a character has a
 * linked database-backed character vault (`characters.characterDocumentMountPointId`),
 * generated and seeded avatars are written into that vault's blob table
 * instead of onto disk. The returned storageKey is the same shim the project
 * bridge uses:
 *
 *   mount-blob:{mountPointId}:{blobId}
 *
 * so existing `FileStorageManager.downloadFile`/`fileExists`/`deleteFile`
 * call sites resolve the bytes without any change. The mount-blob helpers
 * (`readMountBlob`, `mountBlobExists`, `deleteMountBlob`) live in
 * `store-blob.ts` and are mount-point-agnostic — they work for any
 * database-backed mount regardless of storeType.
 *
 * Layout inside the vault:
 *
 *   images/avatar.webp                 — the canonical main avatar
 *                                        (each new one takes the path under a
 *                                        link id of its own; main is a
 *                                        snapshot of `defaultImageId` at write
 *                                        time, not a live alias)
 *   images/history/<safeFilename>      — every generated history entry; the
 *                                        original timestamped filename is
 *                                        preserved, with `(2)` etc. collision
 *                                        bumping
 *
 * Filesystem and Obsidian character mounts are intentionally not handled here —
 * a filesystem-backed vault already manages its own on-disk layout.
 *
 * @module file-storage/character-vault-bridge
 */

import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import path from 'path';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { transcodeToWebP } from '@/lib/mount-index/blob-transcode';
import { assertRoomToSave, ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { resolveOwnerStore } from '@/lib/mount-index/reach';
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events';
import { buildMountBlobStorageKey } from './mount-blob-key';
import { sanitizeLeafName, VAULT_AVATAR_HISTORY_FOLDER, VAULT_MAIN_AVATAR_PATH } from './bridge-path-helpers';
import { writeStoreBlob, type StoredBlob } from './store-blob';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { linkMetaWriteOf } from './link-meta-write';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { refreshStatsInBackground } from '@/lib/mount-index/refresh-stats';
import { isJobChild } from '@/lib/process/runtime';

interface CharacterVaultTarget {
  mountPointId: string;
  mountPointName: string;
}

/**
 * Look up the database-backed character vault for the given character, if any.
 * Returns null when the character has no vault, when the vault row points at a
 * filesystem/obsidian mount, or when the vault row is missing.
 *
 * The vault is the owner's store, so it is found by the one owner → store
 * resolver, `resolveOwnerStore` (archived characters allowed: their vaults
 * still read). Its reads are raw, so a character whose vault overlay is broken
 * still finds a sound vault. The bridge has no caller identity of its own (one
 * user per instance), so the owner check is the character row's own user.
 *
 * Null means only "no such vault": its reads run in the strict scope.
 *
 * @throws when the character or the vault cannot be read
 */
export async function getCharacterVaultStore(
  characterId: string | null | undefined
): Promise<CharacterVaultTarget | null> {
  if (!characterId) return null;

  return withStrictRepositoryFailures(async () => {
    const repos = getRepositories();
    const row = await repos.characters.findByIdRaw(characterId);
    if (!row) return null;
    const owned = await resolveOwnerStore('character', characterId, repos, {
      archived: 'allow',
      context: 'character-vault-bridge',
    });
    if (!owned) return null;

    const mp = await repos.docMountPoints.findById(owned.mountPointId);
    if (!mp) return null;
    if (mp.mountType !== 'database' || mp.storeType !== 'character') {
      logger.debug('Character store is not a database-backed vault', {
        context: 'file-storage.character-vault-bridge',
        characterId,
        mountPointId: mp.id,
        mountType: mp.mountType,
        storeType: mp.storeType,
      });
      return null;
    }

    return { mountPointId: mp.id, mountPointName: mp.name };
  });
}

/**
 * Refuse a portrait the character's vault cannot take, before a provider is
 * asked, and paid, to draw it. A character with no vault is let through: the
 * write tells that. A read, so the job child asks it itself.
 */
export async function guardCharacterVault(characterId: string, door: string): Promise<void> {
  const vault = await getCharacterVaultStore(characterId);
  if (vault) await guardStoreWriteById(vault.mountPointId, 'write', { door });
}

interface WriteAvatarInput extends LinkMetaWrite {
  characterId: string;
  /**
   * `'main'` replaces `images/avatar.webp`; `'history'` appends a
   * new blob under `images/history/` with collision bumping.
   */
  kind: 'main' | 'history';
  /** Original filename — used as-is for history; ignored for main. */
  filename: string;
  content: Buffer;
  contentType: string;
  description?: string;
}

/**
 * Write an avatar into the character's vault. Caller must have verified that
 * a vault exists via `getCharacterVaultStore()`; this throws otherwise.
 *
 * For `kind: 'main'` any existing blob at `images/avatar.webp` is replaced by
 * one with a new link id, in one transaction: a write that fails leaves the
 * earlier portrait as it was. For `kind: 'history'` the original filename is preserved with `(2)` etc.
 * collision bumping inside `images/history/`.
 *
 * Image MIME types that sharp can decode are transcoded to WebP; everything
 * else is stored as-is — the same policy the project bridge uses.
 */
export async function writeCharacterAvatarToVault(
  input: WriteAvatarInput
): Promise<StoredBlob> {
  // In the forked job child the DB connection is readonly and writes are
  // buffered (no read-your-writes). The `linkBlobContent` insert below returns
  // a server-generated `blobId`/`linkId` (deduped by sha, so it may reference a
  // pre-existing blob) that gets baked into the returned `storageKey` and
  // persisted into `files.create`; a buffered/synthetic id would dangle. Route
  // the whole write to the parent's RW connection via host-RPC and return the
  // real result. Mirrors `FileStorageManager.uploadFile`.
  if (isJobChild()) {
    const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client');
    return callHost<StoredBlob>('writeCharacterAvatarToVault', input);
  }

  const target = await getCharacterVaultStore(input.characterId);
  if (!target) {
    throw new Error(
      `Character ${input.characterId} has no linked database-backed vault`
    );
  }

  // -------------------------------------------------------------------------
  // `kind: 'main'` — replace the canonical main avatar.
  //
  // Not routed through the shared blob write: its `overwrite` re-points the
  // link that is already at the path and so keeps that link's id, where this
  // path wants a new one (`mintNewLink`). The returned `linkId` is what callers
  // record as the character's image, so a new avatar is a new id.
  // -------------------------------------------------------------------------
  if (input.kind === 'main') {
    const repos = getRepositories();
    const relativePath = VAULT_MAIN_AVATAR_PATH;
    await guardStoreWriteById(target.mountPointId, 'write', { door: 'writeCharacterAvatarToVault', relativePath });
    const transcoded = await transcodeToWebP(input.content, input.contentType);

    await assertRoomToSave(target.mountPointId, relativePath);
    const folderId = await ensureFolderPath(target.mountPointId, 'images');

    const safeOriginalName = sanitizeLeafName(input.filename);
    const { link, blobId } = await repos.docMountFileLinks.linkBlobContent({
      mountPointId: target.mountPointId,
      relativePath,
      fileName: path.posix.basename(relativePath),
      folderId,
      originalFileName: safeOriginalName || path.posix.basename(relativePath),
      originalMimeType: input.contentType,
      storedMimeType: transcoded.storedMimeType,
      sha256: transcoded.sha256,
      description: input.description ?? '',
      data: transcoded.data,
      // The earlier portrait goes, and the new one's meta and subjects come, in
      // the transaction that stores the bytes.
      mintNewLink: true,
      linkMeta: linkMetaWriteOf(input),
    });
    logger.debug('Wrote the main avatar to a character vault', {
      context: 'file-storage.character-vault-bridge',
      characterId: input.characterId,
      mountPointId: target.mountPointId,
      linkId: link.id,
    });

    emitDocumentWritten({ mountPointId: target.mountPointId, relativePath });
    refreshStatsInBackground(repos, target.mountPointId, 'a main avatar');

    return {
      storageKey: buildMountBlobStorageKey(target.mountPointId, blobId),
      mountPointId: target.mountPointId,
      blobId,
      linkId: link.id,
      relativePath,
      storedMimeType: transcoded.storedMimeType,
      sizeBytes: transcoded.data.length,
      sha256: transcoded.sha256,
    };
  }

  // `kind: 'history'` — a new blob under `images/history/`, bumped to a free
  // name when the filename is taken.
  const safeName = sanitizeLeafName(input.filename);
  return writeStoreBlob({
    mountPointId: target.mountPointId,
    relativePath: `${VAULT_AVATAR_HISTORY_FOLDER}/${safeName}`,
    content: input.content,
    contentType: input.contentType,
    originalFileName: safeName,
    description: input.description,
    ...linkMetaWriteOf(input),
    collision: 'unique-suffix',
  });
}
