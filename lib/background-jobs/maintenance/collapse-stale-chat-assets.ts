/**
 * Stale-chat asset collapse
 *
 * When a chat has gone quiet (no activity for STALE_CHAT_RETENTION_DAYS), the
 * generated story-backgrounds and wardrobe avatars it accumulated over its
 * lifetime are mostly dead weight: only the *currently-referenced* ones
 * (`chat.storyBackgroundImageId` and each `chat.characterAvatars[].imageId`)
 * still matter. This sweep deletes every other GENERATED image linked to the
 * stale chat, releasing the orphaned bytes through the existing hard-link GC.
 *
 * It is gated on CHAT staleness, never per-asset age — an active chat is never
 * touched no matter how many backgrounds it has piled up. The collapse is
 * non-destructive to the story: it removes only superseded background/avatar
 * variants, never messages or memories.
 *
 * ## Why this runs on the parent process
 * Deletion bottoms out in `docMountFileLinks.deleteWithGC`, which opens a write
 * transaction on the raw mount-index DB. That is impossible in the forked job
 * child (readonly connection + buffered writes), so this is invoked inline by
 * the parent-side maintenance scheduler, not as a background job.
 *
 * ## What it reads and what it deletes
 * `chat.storyBackgroundImageId` and `chat.characterAvatars[].imageId` hold
 * the picture's `doc_mount_file_links.id` (the story-background and
 * character-avatar handlers bind the link their bridge wrote). The candidates
 * are the stored files filed for the chat (subjects of their links, what
 * `files.linkedTo` held) whose link meta says GENERATED / IMAGE (refactor 4.17
 * Phase 8, `findStoredFilesBySubject`). A candidate is deleted by its link,
 * where it now is, through its store's own delete door (`deleteFile`,
 * `lib/mount-index/file-ops.ts`), never a raw link delete. Refactor 4.17
 * Phase 11: no `files` row stands behind it any more; the link is the file.
 * The keep-set is resolved through `resolveStoredFileImage` and matched on
 * both id AND content sha256.
 *
 * ## Safety
 * A generated image the user saved to an album/gallery or promoted to a
 * character default is intentional content and must survive. We skip a
 * candidate when ANY of these holds (when unsure, skip):
 *  - its id is in the keep-set, or its sha256 matches a kept asset's sha256;
 *  - its bytes also surface as a `photos/` album link or a 'character'-vault
 *    link (via the sha256 reverse index); or
 *  - its link is referenced as a character `defaultImageId` or an
 *    `avatarOverrides[].imageId`; or
 *  - its link is itself a `photos/` link.
 *
 * Each of these is read strictly: a picture that cannot be judged, because a
 * read failed or a character's list of avatars is damaged, is kept and the
 * sweep goes on. What a character uses is asked of its row
 * (`characters.findPictureUsers`), so an unreadable vault hides nothing.
 *
 * And if a chat's keep-set can't be fully resolved (a keep-id resolution
 * throws), the whole chat's collapse is skipped for that run rather than risk
 * deleting a current asset whose protecting sha256 went missing.
 */

import { logger } from '@/lib/logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveStoredFileImage } from '@/lib/files/stored-file-ref';
import { findStoredFilesBySubject, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { readPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { isInAlbum } from '@/lib/photos/album-places';
import type { ChatMetadata } from '@/lib/schemas/types';
import { resolveStaleChatDays, retentionCutoff } from './retention-constants';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'maintenance.collapse-stale-chat-assets' });

export interface StaleChatCollapseSummary {
  /** Total chats examined. */
  chatsScanned: number;
  /** Chats found stale (eligible for collapse). */
  staleChats: number;
  /** Stale chats from which at least one asset was deleted. */
  chatsCollapsed: number;
  /** Superseded generated pictures deleted (each a stored file, by its link). */
  filesDeleted: number;
  /**
   * Best-effort upper bound on bytes reclaimed (sum of deleted files' recorded
   * sizes). Actual reclaim is lower when bytes are shared via sha256 dedup and
   * survive the hard-link GC — we don't thread the per-link `fileGC` flag back
   * through the deletion chokepoint, so this is an estimate, not a guarantee.
   */
  bytesReleasedEstimate: number;
}

/**
 * True when the chat's last *played* activity is older than the staleness
 * cutoff. "Played" means a message authored by a participant character or the
 * human user — `getLastPlayedMessageAt` excludes Staff / personified-feature
 * announcements (Lantern, Aurora, Host, Prospero, Carina, Concierge, Commonplace
 * Book, Ariel, Suparṇā, Librarian), which persist as `type: 'message'` rows and
 * therefore bump the chat's `lastMessageAt` even though no character actually
 * spoke. We must NOT let such a whisper keep a quiet chat's images alive.
 *
 * Falls back to `chat.updatedAt` only when the chat has no played messages at
 * all (a brand-new or transcript-less chat), matching the previous "unknown
 * activity — never touch" safety: a null/NaN timestamp is never stale.
 *
 * Exported as THE staleness gate for every stale-gated maintenance sweep
 * (asset collapse, cache collapse), so they can never disagree on what
 * "stale" means. Note that conversation-chunk embeddings are NOT stale-gated
 * any more — they are never cold-tiered, so the startup render/embed
 * reconcile treats every chat, stale or not, the same way.
 *
 * Takes only the fields it reads (`id`, `updatedAt`) so callers that scan
 * with raw SQL don't have to hydrate full ChatMetadata rows.
 */
export async function isStale(
  chat: Pick<ChatMetadata, 'id' | 'updatedAt'>,
  cutoffMs: number,
  repos: ReturnType<typeof getRepositories>,
): Promise<boolean> {
  const lastPlayedAt = await repos.chats.getLastPlayedMessageAt(chat.id);
  const lastActivity = lastPlayedAt ?? chat.updatedAt;
  if (!lastActivity) return false; // unknown activity — never touch
  const ms = new Date(lastActivity).getTime();
  if (Number.isNaN(ms)) return false;
  return ms < cutoffMs;
}

/**
 * Walk every chat and apply `collapse` to each one that is stale at
 * `cutoffMs`. Chats are processed independently: a throw is handed to
 * `onFailure` and the walk continues, so one bad chat cannot abort the rest.
 * Staleness is decided one chat at a time through {@link isStale} —
 * deliberately not batched — so every stale-gated sweep asks the identical
 * question.
 *
 * @returns how many chats were scanned and how many of them were stale
 */
export async function forEachStaleChat(
  repos: ReturnType<typeof getRepositories>,
  cutoffMs: number,
  collapse: (chat: ChatMetadata) => Promise<void>,
  onFailure: (chat: ChatMetadata, error: unknown) => void,
): Promise<{ chatsScanned: number; staleChats: number }> {
  const allChats = await repos.chats.findAll();
  let staleChats = 0;
  for (const chat of allChats) {
    if (!(await isStale(chat, cutoffMs, repos))) continue;
    staleChats++;
    try {
      await collapse(chat);
    } catch (error) {
      onFailure(chat, error);
    }
  }
  return { chatsScanned: allChats.length, staleChats };
}

/**
 * Build the keep-set for a chat: the ids it currently references plus their
 * resolved content hashes, so a current asset is protected whether a
 * candidate is the very link the chat binds or another link to its bytes.
 */
async function buildKeepSet(
  chat: ChatMetadata,
  repos: ReturnType<typeof getRepositories>,
): Promise<{ keepIds: Set<string>; keepShas: Set<string> }> {
  const keepIds = new Set<string>();
  const keepShas = new Set<string>();

  const candidateIds: string[] = [];
  if (chat.storyBackgroundImageId) candidateIds.push(chat.storyBackgroundImageId);

  // characterAvatars is an object map keyed by characterId:
  //   { [characterId]: { imageId, generatedAt, afterMessageCount } }
  const avatars = chat.characterAvatars;
  if (avatars && typeof avatars === 'object') {
    for (const entry of Object.values(avatars as Record<string, unknown>)) {
      if (entry && typeof entry === 'object') {
        const imageId = (entry as { imageId?: unknown }).imageId;
        if (typeof imageId === 'string' && imageId) candidateIds.push(imageId);
      }
    }
  }

  for (const id of candidateIds) {
    keepIds.add(id);
    // Let resolution errors propagate. An incomplete keep-set is dangerous:
    // a copy of the current background/avatar filed under another link is
    // guarded ONLY by its sha256 (the bound link id won't match the copy's),
    // so a transient resolve failure that drops the sha could make the
    // *current* asset look deletable. The caller wraps each chat in try/catch,
    // so a throw here aborts this chat's collapse before any deletion ("when
    // unsure, skip") and it retries on the next sweep. A clean `null` (the id
    // names no link) is safe: there is no live asset to protect.
    const resolved = await resolveStoredFileImage(id, repos);
    if (resolved?.sha256) keepShas.add(resolved.sha256);
  }

  return { keepIds, keepShas };
}

/**
 * Decide whether a candidate generated image is safe to delete. Returns a
 * reason string when it must be SKIPPED, or null when it is safe to reap.
 * Throws when it cannot tell.
 */
async function skipReason(
  record: StoredFileRecord,
  keepIds: Set<string>,
  keepShas: Set<string>,
  repos: ReturnType<typeof getRepositories>,
): Promise<string | null> {
  if (keepIds.has(record.linkId)) return 'current';
  if (record.link.sha256 && keepShas.has(record.link.sha256)) return 'current-sha';

  // Saved to a character album / user gallery, or hard-linked into a vault:
  // intentional content the user kept. The bytes are deduped by sha256, so any
  // such save surfaces here regardless of which feature created it.
  if (record.link.sha256) {
    const summary = await readPhotoLinkSummaryBySha256(record.link.sha256, repos);
    if (summary.linkers.some((l) => l.isPhotoAlbum || l.mountStoreType === 'character')) {
      return 'album-or-vault-link';
    }
  }

  // The link itself is an album picture: never a superseded leftover.
  if (await isInAlbum(record.link, repos, { strict: true })) return 'album-link';

  // Promoted to a character default or used as an avatar override (possibly in
  // another, still-active chat): character-level content, out of scope.
  if (await isCharacterReferenced(record.linkId, repos)) return 'character-reference';

  return null;
}

/** True when a link id is any character's default or avatar override. */
async function isCharacterReferenced(
  linkId: string,
  repos: ReturnType<typeof getRepositories>,
): Promise<boolean> {
  return (await repos.characters.findPictureUsers([linkId])).length > 0;
}

/**
 * Delete one candidate: its link where it now is, through its store's own
 * delete door (`deleteFile`, `lib/mount-index/file-ops.ts`: the link's meta,
 * subjects and aliases go with it, and the content when no other link holds
 * it). True when it went.
 *
 * Not `deleteStoredFile`: this sweep runs with no one to ask, and has always
 * deleted a superseded picture without asking what still names it (a message
 * attachment shows the deleted-picture placeholder). The door would either
 * refuse such a picture or rewrite the message; which the sweep should do is
 * the owner's to decide.
 */
async function deleteCandidate(chatId: string, record: StoredFileRecord): Promise<boolean> {
  moduleLogger.debug('Deleting stale-chat asset through its store', {
    chatId,
    linkId: record.linkId,
    mountPointId: record.link.mountPointId,
  });
  try {
    // Loaded on use: the store's file operations pull in the write pipeline.
    const { deleteFile } = await import('@/lib/mount-index/file-ops');
    const result = await deleteFile({ mountPointId: record.link.mountPointId, relativePath: record.link.relativePath, linkId: record.linkId });
    return result.deleted;
  } catch (error) {
    moduleLogger.warn('Could not delete a stale-chat asset from its store; keeping it', {
      chatId,
      linkId: record.linkId,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/** Collapse a single stale chat. Idempotent — a no-op once already collapsed. */
async function collapseOneChat(
  chat: ChatMetadata,
  repos: ReturnType<typeof getRepositories>,
): Promise<{ deleted: number; bytes: number }> {
  const { keepIds, keepShas } = await withStrictRepositoryFailures(() => buildKeepSet(chat, repos));

  // Generated story-backgrounds AND wardrobe avatars are both filed for the
  // chat, with link meta source/category = GENERATED/IMAGE. By construction
  // the only chat a generated asset is filed for is this one (the rest of its
  // subjects are characterIds), so this never reaches another chat's assets.
  const filed = await findStoredFilesBySubject(chat.id, repos);
  const generated = filed.filter((record) => record.meta?.source === 'GENERATED' && record.meta.category === 'IMAGE');
  moduleLogger.debug('Stale-chat collapse candidates', { chatId: chat.id, filed: filed.length, generated: generated.length });

  let deleted = 0;
  let bytes = 0;
  const unjudged: string[] = [];
  let firstError: unknown;

  for (const record of generated) {
    let skip: string | null;
    try {
      skip = await withStrictRepositoryFailures(() => skipReason(record, keepIds, keepShas, repos));
    } catch (error) {
      firstError ??= error;
      unjudged.push(record.linkId);
      continue;
    }
    if (skip) {
      moduleLogger.debug('Kept stale-chat asset', { chatId: chat.id, linkId: record.linkId, reason: skip });
      continue;
    }

    const removed = await deleteCandidate(chat.id, record);
    if (removed) {
      deleted++;
      bytes += record.link.fileSizeBytes ?? 0;
    }
  }

  if (unjudged.length > 0) {
    moduleLogger.warn('Kept stale-chat assets whose uses could not be read', {
      chatId: chat.id,
      kept: unjudged.length,
      linkIds: unjudged.slice(0, 20),
      error: getErrorMessage(firstError),
    });
  }

  if (deleted > 0) {
    moduleLogger.info('Collapsed stale chat assets', {
      chatId: chat.id,
      deleted,
      bytesReleasedEstimate: bytes,
    });
  }

  return { deleted, bytes };
}

/**
 * Collapse every stale chat's superseded generated assets. Each chat is
 * processed independently so one failure cannot abort the rest.
 */
export async function collapseStaleChatAssets(
  now: number = Date.now(),
): Promise<StaleChatCollapseSummary> {
  const repos = getRepositories();
  const cutoffMs = retentionCutoff(await resolveStaleChatDays(), now).getTime();

  let chatsCollapsed = 0;
  let filesDeleted = 0;
  let bytesReleasedEstimate = 0;

  const { chatsScanned, staleChats } = await forEachStaleChat(
    repos,
    cutoffMs,
    async (chat) => {
      const { deleted, bytes } = await collapseOneChat(chat, repos);
      if (deleted > 0) {
        chatsCollapsed++;
        filesDeleted += deleted;
        bytesReleasedEstimate += bytes;
      }
    },
    (chat, error) => {
      moduleLogger.warn('Failed to collapse stale chat — continuing', {
        chatId: chat.id,
        error: getErrorMessage(error),
      });
    },
  );

  const summary: StaleChatCollapseSummary = {
    chatsScanned,
    staleChats,
    chatsCollapsed,
    filesDeleted,
    bytesReleasedEstimate,
  };
  moduleLogger.info('Stale-chat asset collapse complete', summary);
  return summary;
}
