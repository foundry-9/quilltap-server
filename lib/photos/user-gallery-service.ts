/**
 * User photo gallery service.
 *
 * The human user's gallery is a deduped roll-up of every `photos/` folder
 * in a non-character store — project stores, Quilltap General, Quilltap
 * Uploads. A character vault's `photos/` folder is that character's own album
 * (Aurora's Photo Gallery) and never joins this roll-up, so a portrait promoted from
 * the Avatar Rolls, or a picture a character kept with `keep_image`, stays in
 * the character's album and out of the operator's. The rest are surfaced
 * together on `/photos`, deduped by sha256 so the same bytes appearing
 * in multiple albums show as a single card with a "linked in N places" badge
 * (whose link list still names any character vault holding the same bytes).
 *
 * `/photos` can also be pointed at any single store's album (`mountPointId`)
 * — a character's vault included — which reads that store alone.
 *
 * The save path still piggy-backs on `linkBlobContent` — same content-
 * addressed hard-link plumbing the rest of the photo system uses — and
 * writes into the Quilltap Uploads mount when called directly. The list
 * path, however, is now mount-agnostic.
 *
 * @module photos/user-gallery-service
 */

import path from 'path';
import { storeMayBeRead } from '@/lib/mount-index/capabilities'
import { truncateText } from '@/lib/utils/truncate-text'
import { logger } from '@/lib/logger';
import { requireUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';
import { storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import type { getRepositories } from '@/lib/database/repositories';
import { readOr } from '@/lib/database/repositories/read-or';
import { refreshStatsInBackground } from '@/lib/mount-index/refresh-stats';
import {
  buildKeptImageMarkdown,
  buildSlugAndFilename,
  parseKeptImageFrontmatter,
  sha256OfString,
  basenameOfRelativePath,
} from './keep-image-markdown';
import { chunkAndInsertExtractedText } from './chunk-extracted-text';
import { albumPictureFor, findPhotoLinkerByHashes, runAlbumSave, withAlbumPath } from './album-picture';
import { albumPathTester, isInAlbum, searchAlbums } from './album-places';
import { getPhotoLinkSummaryBySha256, type PhotoLinkSummary } from './photo-link-summary';
import type { DocMountPoint, GenerationModeration } from '@/lib/schemas/mount-index.types';
import { findUncensoredBadges, withGenerationModeration } from './uncensored-images';
import { SceneStateSchema } from '@/lib/schemas/chat.types';
import { getErrorMessage } from '@/lib/error-utils'
import { deleteStoredFile, type WatchRemoval } from '@/lib/files/delete-stored-file';
import type { FileAssociation } from '@/lib/files/get-file-associations';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';

const USER_LINKED_BY_NAME = 'You';

/**
 * The one rule for which stores belong to `/photos`: every store that may be
 * read, frozen ones included, except a character vault, whose `photos/` folder is the character's album.
 */
function isUserGalleryMount(mountPoint: { storeType?: string | null }): boolean {
  return mountPoint.storeType !== 'character';
}

async function isUserGalleryLink(
  link: { mountPointId: string; relativePath: string },
  repos: ReturnType<typeof getRepositories>
): Promise<boolean> {
  if (!(await isInAlbum(link, repos))) return false;
  const mountPoint = await repos.docMountPoints.findById(link.mountPointId);
  return !!mountPoint && isUserGalleryMount(mountPoint);
}

export interface SaveToUserGalleryInput {
  /**
   * The stored file to save: a `doc_mount_file_links.id` (an upload, a
   * generated picture, a picture in any album). The bytes are read from the
   * link (#260); a retired `files.id` is not accepted (refactor 4.17 Phase 5).
   */
  linkId: string;
  caption?: string | null;
  tags?: string[];
  /** Optional chat id so scene state can be captured (matches keep_image). */
  chatId?: string | null;
  userId: string;
  repos: ReturnType<typeof getRepositories>;
}

export interface SaveToUserGalleryOutput {
  linkId: string;
  mountPointId: string;
  mountPointName: string;
  relativePath: string;
  keptAt: string;
  fileId: string;
  sha256: string;
}

export interface UserGalleryEntry {
  /** doc_mount_file_links.id — pass to delete/attach. */
  linkId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  /** The mount-blob URL the UI can use as a thumbnail src. */
  blobUrl: string;
  mimeType: string;
  sha256: string;
  fileSizeBytes: number;
  keptAt: string;
  caption: string | null;
  tags: string[];
  /** Excerpt of the original generation prompt, when known. */
  generationPromptExcerpt: string;
  /** Cosine score from semantic search when a query was supplied. */
  relevanceScore?: number;
  /** Reverse-index summary: every hard link to these bytes. */
  linkSummary: PhotoLinkSummary;
  /**
   * Set when an uncensored profile drew these bytes (`findUncensoredBadges`,
   * by sha256); null otherwise. Drives the gallery's Uncensored badge.
   */
  generationModeration?: GenerationModeration | null;
}

export interface ListUserGalleryInput {
  /**
   * Show one store's album — a character's vault, a project store, Quilltap
   * General, any document store — instead of the operator's own gallery.
   * Same search, dedupe and paging either way.
   */
  mountPointId?: string | null;
  query?: string;
  tags?: string[];
  limit?: number;
  offset?: number;
  userId: string;
  repos: ReturnType<typeof getRepositories>;
}

export interface ListUserGalleryOutput {
  entries: UserGalleryEntry[];
  total: number;
  hasMore: boolean;
}

const DEFAULT_LIMIT = 24;

/**
 * Save (hard-link) a stored image, by its link, into the user's photo gallery.
 * Mirrors the character-vault `keep_image` flow: writes a Markdown context
 * document into `extractedText`, chunks and embeds it, and dedupes by sha256
 * so two saves of the same image share the same underlying content row.
 */
export async function saveToUserGallery(
  input: SaveToUserGalleryInput
): Promise<SaveToUserGalleryOutput> {
  const { caption, tags, chatId, userId, repos } = input;

  const target = await requireUserUploadsStore();

  const source = await resolveGallerySource(input);
  const picture = await albumPictureFor(target.mountPointId, source.buffer, source.mimeType);

  // Capture scene state (if chatId was supplied) for the same provenance
  // story the character vault tells.
  let parsedSceneState = null;
  let sceneStateMalformed = false;
  if (chatId) {
    const chat = await repos.chats.findById(chatId);
    const raw = chat?.sceneState;
    if (raw !== null && raw !== undefined) {
      const parseResult = SceneStateSchema.safeParse(raw);
      if (parseResult.success) {
        parsedSceneState = parseResult.data;
      } else {
        sceneStateMalformed = true;
      }
    }
  }

  const keptAt = new Date().toISOString();
  const markdown = buildKeptImageMarkdown({
    generationPrompt: source.generationPrompt,
    generationRevisedPrompt: source.generationRevisedPrompt,
    generationModel: source.generationModel,
    sceneState: parsedSceneState,
    sceneStateMalformed,
    linkedByName: USER_LINKED_BY_NAME,
    linkedById: userId,
    linkedByRole: 'user',
    tags: tags ?? [],
    caption: caption ?? null,
    keptAt,
  });
  const extractedTextSha256 = sha256OfString(markdown);

  const { filename } = buildSlugAndFilename({
    caption: caption ?? null,
    generationPrompt: source.generationPrompt,
    mimeType: source.mimeType,
    keptAt,
  });

  const { link } = await runAlbumSave(target.mountPointId, { door: 'photos.saveToUserGallery' }, async () => {
    // Re-save guard: refuse a second save of the same picture in the user's
    // photos/ folder. Use the link summary helper to find any existing entry.
    const existingInGallery = await findPhotoLinkerByHashes(
      picture.knownHashes,
      target.mountPointId,
      repos
    );
    if (existingInGallery) {
      throw new Error(
        `Image already saved to your gallery at ${existingInGallery.relativePath} on ${existingInGallery.linkedAt}`
      );
    }

    return withAlbumPath(target.mountPointId, filename, picture, async (requestedPath) => {
      const folderId = await ensureFolderPath(target.mountPointId, path.posix.dirname(requestedPath));
      return repos.docMountFileLinks.linkBlobContent({
        mountPointId: target.mountPointId,
        relativePath: requestedPath,
        fileName: basenameOfRelativePath(requestedPath),
        folderId,
        originalFileName: source.originalFilename,
        originalMimeType: source.mimeType,
        storedMimeType: picture.storedMimeType,
        sha256: picture.sha256,
        data: picture.data,
        description: caption ?? '',
        extractedText: markdown,
        extractedTextSha256,
        extractionStatus: 'converted',
        createOnly: true,
      });
    });
  });
  // Where the picture really is, and the hash of the bytes really stored.
  const { relativePath, sha256 } = link;

  await chunkAndInsertExtractedText({
    linkId: link.id,
    mountPointId: target.mountPointId,
    relativePath,
    extractedText: markdown,
    repos,
  });

  invalidateMountPoint(target.mountPointId);
  emitDocumentWritten({ mountPointId: target.mountPointId, relativePath });
  refreshStatsInBackground(repos, target.mountPointId, 'a picture saved to My Photos');
  enqueueEmbeddingJobsForMountPoint(target.mountPointId).catch(err => {
    logger.warn('Failed to enqueue embedding after saveToUserGallery', {
      mountPointId: target.mountPointId,
      error: getErrorMessage(err),
    });
  });

  logger.info('Saved image to user gallery', {
    contentId: source.fileId,
    sourceLinkId: input.linkId ?? null,
    sha256,
    linkId: link.id,
    mountPointId: target.mountPointId,
    relativePath,
    userId,
  });

  const mp = await readOr(null, () => repos.docMountPoints.findById(target.mountPointId), 'the picture is saved; its store goes by its usual name');
  return {
    linkId: link.id,
    mountPointId: target.mountPointId,
    mountPointName: mp?.name ?? 'Quilltap Uploads',
    relativePath,
    keptAt,
    fileId: source.fileId,
    sha256,
  };
}

interface GallerySource {
  buffer: Buffer;
  /** The source link's content id (`doc_mount_files.id`). */
  fileId: string;
  mimeType: string;
  originalFilename: string;
  generationPrompt: string | null;
  generationRevisedPrompt: string | null;
  generationModel: string | null;
}

/**
 * Read the bytes and provenance of what is being saved. The request names it
 * by `linkId`, resolved through `resolveStoredFile`. The provenance
 * (generation prompt, model) is the link's meta (refactor 4.17 Phase 8 part
 * 2), which a picture stored before then also carries (the Phase 7 backfill).
 */
async function resolveGallerySource(input: SaveToUserGalleryInput): Promise<GallerySource> {
  const { linkId: id, repos } = input;
  const resolved = await resolveStoredFile(id, repos);
  if (!resolved) {
    logger.debug('User gallery save names no stored file', { id });
    throw new Error(`Image not found: ${id}`);
  }
  const { link } = resolved;
  const meta = (await repos.docMountLinkMeta.findByLinkIds([resolved.linkId])).get(resolved.linkId) ?? null;
  const mimeType = storedMimeTypeOf(link);
  if (!mimeType.startsWith('image/') && meta?.category !== 'IMAGE') {
    throw new Error(`File ${id} is not an image`);
  }
  const bytes = await readStoredFileBytes(link);
  if (!bytes || bytes.bytes.length === 0) {
    throw new Error(`Image ${id} has empty bytes`);
  }
  logger.debug('Resolved stored file for user gallery save', {
    id,
    linkId: resolved.linkId,
    via: resolved.via,
    hasMeta: !!meta,
  });
  return {
    buffer: bytes.bytes,
    fileId: link.fileId,
    mimeType,
    originalFilename: storedFileNameOf(link),
    generationPrompt: meta?.generationPrompt ?? null,
    generationRevisedPrompt: meta?.generationRevisedPrompt ?? null,
    generationModel: meta?.generationModel ?? null,
  };
}

/**
 * List the user's gallery entries — every `photos/` link across every
 * non-character mount point that may be read, deduped by sha256 — or, with
 * `mountPointId`, the `photos/` links in that one store. With `query` set, ranks by
 * semantic similarity over the saved markdown (prompt + scene + caption +
 * tags); otherwise returns most-recent first.
 *
 * Each entry surfaces the *primary* link (the most recently created one for
 * a given sha256) plus the full link-summary so the UI can show how many
 * other places the same bytes live and which characters/projects own them.
 */
export async function listUserGallery(
  input: ListUserGalleryInput
): Promise<ListUserGalleryOutput> {
  const { mountPointId, query, tags, limit, offset, repos } = input;

  const effectiveLimit = Math.max(1, Math.min(limit ?? DEFAULT_LIMIT, 200));
  const effectiveOffset = Math.max(0, offset ?? 0);

  // 1. Fan out across the album's stores and collect links whose
  //    relativePath lives under `photos/`: one named store, or every
  //    non-character store that may be read. Quilltap is single-user, so we don't filter by
  //    userId at the link layer.
  const mountPoints = await resolveAlbumMountPoints(mountPointId ?? null, repos);
  logger.debug('Listing user gallery', {
    mountPointId: mountPointId ?? null,
    galleryMounts: mountPoints.length,
    hasQuery: !!query,
  });
  const allPhotoLinks: Array<{
    link: Awaited<ReturnType<typeof repos.docMountFileLinks.findByMountPointId>>[number];
    mountPointId: string;
  }> = [];
  for (const mp of mountPoints) {
    const links = await repos.docMountFileLinks.findByMountPointId(mp.id);
    const isAlbumPath = await albumPathTester(mp);
    for (const link of links) {
      if (isAlbumPath(link.relativePath)) {
        allPhotoLinks.push({ link, mountPointId: mp.id });
      }
    }
  }

  if (allPhotoLinks.length === 0) {
    return { entries: [], total: 0, hasMore: false };
  }

  // 2. Dedupe by sha256. For each unique image, keep the most recently
  //    created link as the "primary" — that's the one whose mount + path
  //    drive the displayed thumbnail and the user-facing remove action.
  const bySha = new Map<string, { primary: typeof allPhotoLinks[number]; relevance?: number }>();
  for (const entry of allPhotoLinks) {
    const existing = bySha.get(entry.link.sha256);
    if (!existing || entry.link.createdAt.localeCompare(existing.primary.link.createdAt) > 0) {
      bySha.set(entry.link.sha256, { primary: entry });
    }
  }

  // 3. Rank. With a query, run semantic search across every mount with at
  //    least one photo link, constrained to `photos/`. Map scores back to
  //    sha256 via the primary link's relativePath. Without a query, sort
  //    by keptAt desc.
  let ranked: Array<{ sha256: string; primary: typeof allPhotoLinks[number]; relevance?: number }> = [];

  if (query && query.trim().length > 0) {
    const photoMountIds = Array.from(new Set(allPhotoLinks.map(e => e.mountPointId)));
    const queryEmbedding = await generateEmbeddingForUser(query);
    const hits = await searchAlbums(queryEmbedding.embedding, {
      mountPointIds: photoMountIds,
      query,
      applyLiteralPhraseBoost: true,
      limit: effectiveLimit * 8,
    }, repos);
    // Build (mountPointId, lowerRelativePath) -> score so we can match the
    // primary link back exactly. Photos with the same caption text across
    // two mounts would otherwise collide on path alone.
    const byKey = new Map<string, number>();
    for (const hit of hits) {
      const key = `${hit.mountPointId}::${hit.relativePath.toLowerCase()}`;
      const prior = byKey.get(key);
      if (prior === undefined || hit.score > prior) byKey.set(key, hit.score);
    }
    for (const [sha256, { primary }] of bySha) {
      // Match against any of the linker rows so a hit in any vault counts.
      let best: number | undefined;
      for (const entry of allPhotoLinks) {
        if (entry.link.sha256 !== sha256) continue;
        const score = byKey.get(`${entry.mountPointId}::${entry.link.relativePath.toLowerCase()}`);
        if (score !== undefined && (best === undefined || score > best)) {
          best = score;
        }
      }
      if (best !== undefined) {
        ranked.push({ sha256, primary, relevance: best });
      }
    }
    ranked.sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0));

    // Cosine similarity has a per-corpus noise floor — random gibberish like
    // "asdfasdf" still scores ~0.55-0.60 against image-prompt embeddings, so
    // the default 0.3 minScore lets thousands of false-positive hits through.
    // Real semantic matches peak distinctly above the noise: e.g. "wardrobe"
    // tops 0.84, "covenant" tops 0.78. Two-stage gate:
    //   1. If the top score is below SEMANTIC_PEAK_GATE, treat the query as
    //      noise and return zero results.
    //   2. Otherwise keep results within SEMANTIC_TRAIL_BAND of the top
    //      score (so the long tail of marginal hits doesn't bloat the page).
    const SEMANTIC_PEAK_GATE = 0.65;
    const SEMANTIC_TRAIL_BAND = 0.2;
    const topScore = ranked[0]?.relevance ?? 0;
    if (topScore < SEMANTIC_PEAK_GATE) {
      ranked = [];
    } else {
      const cutoff = topScore - SEMANTIC_TRAIL_BAND;
      ranked = ranked.filter(r => (r.relevance ?? 0) >= cutoff);
    }
  } else {
    ranked = Array.from(bySha.entries()).map(([sha256, { primary }]) => ({ sha256, primary }));
    ranked.sort((a, b) => b.primary.link.createdAt.localeCompare(a.primary.link.createdAt));
  }

  // 4. Apply optional tag filter. Tags are pulled from kept-image
  //    frontmatter on the primary link; if a non-primary link has different
  //    tags they're still visible via the link-summary expansion in the UI.
  const filtered: typeof ranked = [];
  for (const candidate of ranked) {
    const meta = parseKeptImageFrontmatter(candidate.primary.link.extractedText ?? null);
    if (tags && tags.length > 0) {
      const lowered = new Set(meta.tags.map(t => t.toLowerCase()));
      const matches = tags.some(t => lowered.has(t.toLowerCase()));
      if (!matches) continue;
    }
    filtered.push(candidate);
  }

  const total = filtered.length;
  const page = filtered.slice(effectiveOffset, effectiveOffset + effectiveLimit);

  const entries: UserGalleryEntry[] = [];
  for (const { primary, relevance } of page) {
    const meta = parseKeptImageFrontmatter(primary.link.extractedText ?? null);
    const linkSummary = await getPhotoLinkSummaryBySha256(primary.link.sha256, repos);
    const blobUrl = buildMountBlobUrl(primary.mountPointId, primary.link.relativePath);
    entries.push({
      linkId: primary.link.id,
      mountPointId: primary.mountPointId,
      relativePath: primary.link.relativePath,
      fileName: primary.link.fileName,
      blobUrl,
      mimeType: primary.link.originalMimeType ?? 'image/webp',
      sha256: primary.link.sha256,
      fileSizeBytes: primary.link.fileSizeBytes,
      keptAt: primary.link.createdAt,
      caption: meta.caption,
      tags: meta.tags,
      generationPromptExcerpt: extractPromptExcerpt(primary.link.extractedText ?? null),
      relevanceScore: relevance,
      linkSummary,
    });
  }

  return {
    entries: await withGenerationModeration(repos, entries),
    total,
    hasMore: effectiveOffset + page.length < total,
  };
}

/**
 * The stores an album reads: the named store alone, or — for the operator's
 * own gallery — every non-character store that may be read.
 */
async function resolveAlbumMountPoints(
  mountPointId: string | null,
  repos: ReturnType<typeof getRepositories>
): Promise<DocMountPoint[]> {
  if (!mountPointId) {
    const readable = await repos.docMountPoints.findReadable();
    return readable.filter(isUserGalleryMount);
  }
  const mountPoint = await repos.docMountPoints.findById(mountPointId);
  if (!mountPoint || !storeMayBeRead(mountPoint)) {
    throw new Error(`Album not found: ${mountPointId}`);
  }
  return [mountPoint];
}

export interface RemoveFromUserGalleryInput {
  linkId: string;
  /**
   * Take the photo out of what uses it first (a portrait, a per-chat
   * override, a message it is attached to). Without it, a photo in use is
   * not removed and the answer carries `inUse`.
   */
  dissociate?: boolean;
  /** What closes the documents open on the picture (`DeleteStoredFileOptions.watchRemoval`). */
  watchRemoval?: WatchRemoval;
  userId: string;
  repos: ReturnType<typeof getRepositories>;
}

/**
 * Remove a gallery entry, through `deleteStoredFile` (refactor 4.17 file
 * identity spec §5.8), the one delete door: its chunks, meta and subjects go
 * with the link, and the bytes when no other link holds them. A photo in use
 * is refused (`inUse`) unless `dissociate`.
 */
export async function removeFromUserGallery(
  input: RemoveFromUserGalleryInput
): Promise<{ deleted: boolean; fileGC: boolean; inUse?: FileAssociation }> {
  const { linkId, repos } = input;
  const link = await repos.docMountFileLinks.findByIdWithContent(linkId);
  if (!link) return { deleted: false, fileGC: false };
  if (!(await isUserGalleryLink(link, repos))) {
    throw new Error('Link is not a gallery entry');
  }
  const result = await deleteStoredFile(linkId, { dissociate: input.dissociate, watchRemoval: input.watchRemoval }, repos);
  if (result.status === 'in-use') {
    logger.debug('[UserGallery] Photo in use; nothing removed', { linkId });
    return { deleted: false, fileGC: false, inUse: result.associations };
  }
  if (result.status === 'not-found') return { deleted: false, fileGC: false };
  invalidateMountPoint(link.mountPointId);
  const left = await readOr(null, () => repos.docMountFileLinks.count({ fileId: link.fileId }), 'the picture is out of the gallery; whether its bytes went is not claimed');
  const fileGC = left === 0;
  return { deleted: true, fileGC };
}

function extractPromptExcerpt(extractedText: string | null): string {
  if (!extractedText) return '';
  const match = extractedText.match(/##\s+Original prompt\s*\n+([^\n][^\n]*(?:\n[^\n#][^\n]*)*)/);
  if (!match) return '';
  const para = match[1].trim();
  return truncateText(para, 200, { trimEnd: true });
}

/**
 * Helper for the chat-attach flow: returns enough metadata to build an
 * outgoing message that re-attaches a gallery item as a normal image
 * attachment. The caller (Salon) is responsible for adding the linkId to the
 * outgoing message's `attachments` array.
 */
export async function getUserGalleryEntry(
  linkId: string,
  repos: ReturnType<typeof getRepositories>
): Promise<UserGalleryEntry | null> {
  const link = await repos.docMountFileLinks.findByIdWithContent(linkId);
  if (!link) return null;
  if (!(await isUserGalleryLink(link, repos))) return null;
  const meta = parseKeptImageFrontmatter(link.extractedText ?? null);
  const linkSummary = await getPhotoLinkSummaryBySha256(link.sha256, repos);
  const uncensored = await findUncensoredBadges(repos, [link.sha256]);
  return {
    generationModeration: uncensored.get(link.sha256) ?? null,
    linkId: link.id,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    fileName: link.fileName,
    blobUrl: buildMountBlobUrl(link.mountPointId, link.relativePath),
    mimeType: link.originalMimeType ?? 'image/webp',
    sha256: link.sha256,
    fileSizeBytes: link.fileSizeBytes,
    keptAt: link.createdAt,
    caption: meta.caption,
    tags: meta.tags,
    generationPromptExcerpt: extractPromptExcerpt(link.extractedText ?? null),
    linkSummary,
  };
}
