/**
 * Photo Album Tool Handlers (keep_image / list_images / show_image / describe_image)
 *
 * Photos are documents in the character vault — a `photos/` subfolder in the
 * character's mount point. `keep_image` makes a hard link to an existing
 * image binary (dedup by sha256) and writes a Markdown context document
 * (prompt + scene snapshot + caption + tags) as the link's extractedText,
 * so the standard character-vault search picks it up. `list_images` is a
 * thin facade over the existing search infrastructure. `show_image`
 * resurfaces a kept image into the current outgoing message.
 *
 * @module tools/handlers/doc-edit/photo-handlers
 */

import { truncateText } from '@/lib/utils/truncate-text';
import type { KeepImageInput, KeepImageOutput } from '../../keep-image-tool';
import type { ListImagesInput, ListImagesOutput, ListedImage } from '../../list-images-tool';
import type { ShowImageInput, AttachedImageDescriptor } from '../../show-image-tool';
import type { DescribeImageInput, DescribeImageOutput } from '../../describe-image-tool';
import type { DocMountFileLinkWithContent, DocMountLinkMeta } from '@/lib/schemas/mount-index.types';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge';
import {
  parseKeptImageFrontmatter,
  basenameOfRelativePath,
} from '@/lib/photos/keep-image-markdown';
import { isPhotosRelativePath, PHOTOS_FOLDER } from '@/lib/photos/photos-paths';
import { captionLine } from '@/lib/research/text';
import { SaveImageToAlbumError } from '@/lib/photos/save-image-to-album';
import { linksLeavingAlbum, saveImageToAlbumInParent } from '@/lib/background-jobs/album-save-bridge';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { findStoredFilesByLinkIds, findStoredFilesBySha256, storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { storedFileCaption } from '@/lib/files/stored-file-caption';
import { isDescriptionLabel } from '@/lib/files/description-label';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { searchDocumentChunks } from '@/lib/mount-index/document-search';
import {
  logger,
  type DocEditToolContext,
  collectPeerCharacterIdsForReads,
  actingCharacterIsOpaqueToVaults,
  isFileClosedToCharacter,
} from './shared';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { pathsThroughLinks } from '@/lib/mount-index/indexed-place';
import { getErrorMessage } from '@/lib/error-utils';
import { toolErrorMessage } from '@/lib/tool-failure';
import { toolHint } from '../../tool-hint';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { noteFileText } from '@/lib/mount-index/closed-file-text';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';
import { isCharacterCaller, isHiddenFromCharacterCaller } from '@/lib/doc-edit/path-resolver';

/**
 * Whether a stored picture is closed to the caller of a picture tool. A
 * character never reaches a picture under a store's `Disguises/` folder
 * (the same rule the path resolver and the blob tools apply), nor one whose
 * link says characters may not read it. The tools answer such a picture as
 * not found, so the refusal does not confirm it exists. The operator's own
 * gallery saves call `saveImageToAlbum` directly and never pass here.
 */
async function storedPictureClosedToCaller(
  link: Pick<DocMountFileLinkWithContent, 'id' | 'mountPointId' | 'relativePath' | 'allowCharacterRead'>,
  context: DocEditToolContext
): Promise<boolean> {
  if (!isCharacterCaller(context)) return false;
  const closed = isHiddenFromCharacterCaller(link.relativePath, context)
    || link.allowCharacterRead === false
    || await closedWhereItReallyIs(link, context);
  if (closed) {
    logger.debug('Picture tools: picture closed to this character; answered as not found', {
      linkId: link.id,
      characterId: context.characterId,
    });
  }
  return closed;
}

/**
 * Whether the place a picture's path leads to on disk closes it, or the file there
 * does by its own text: one an earlier version filed under a linked folder has an
 * open entry at a path that does not name `Disguises/`, and a file closed since the
 * last scan has an open entry until the next. The doc tools' own gate is asked, or
 * the tool goes on to say what kind of file it is.
 */
async function closedWhereItReallyIs(
  link: Pick<DocMountFileLinkWithContent, 'id' | 'mountPointId' | 'relativePath'>,
  context: DocEditToolContext
): Promise<boolean> {
  try {
    const store = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(link.mountPointId));
    if (store && !storeMayBeRead(store)) return true;
    // Nothing on disk to follow or to ask: the picture's own row is the answer.
    if (!store || store.mountType === 'database') return false;
    const places = await pathsThroughLinks(store, link.relativePath);
    if (Object.values(places).some((at) => isHiddenFromCharacterCaller(at, context))) return true;
    return await isFileClosedToCharacter({
      absolutePath: '', scope: 'document_store', mountPointId: store.id, mountType: store.mountType,
      relativePath: link.relativePath, ...places,
    }, context);
  } catch (error) {
    logger.warn('Picture tools: a picture\'s place on disk could not be followed; answered as not found', {
      linkId: link.id,
      error: getErrorMessage(error),
    });
    return true;
  }
}

interface ResolvedCharacterVault {
  characterId: string;
  characterName: string;
  mountPointId: string;
  mountPointName: string;
}

async function resolveActingCharacterVault(
  context: DocEditToolContext
): Promise<ResolvedCharacterVault | null> {
  if (!context.characterId) return null;
  const repos = getRepositories();
  const character = await repos.characters.findById(context.characterId);
  if (!character) return null;
  const vault = await getCharacterVaultStore(context.characterId);
  if (!vault) return null;
  return {
    characterId: character.id,
    characterName: character.name,
    mountPointId: vault.mountPointId,
    mountPointName: vault.mountPointName,
  };
}

/**
 * The shared preamble for the custodial photo tools: require a character
 * context, then resolve the acting character's vault. Returns either the
 * resolved vault or the exact error string the caller should surface.
 */
async function requireActingCharacterVault(
  context: DocEditToolContext,
  toolName: string
): Promise<
  | { ok: true; vault: ResolvedCharacterVault }
  | { ok: false; error: string }
> {
  if (!context.characterId) {
    return { ok: false, error: `${toolName} requires a character context` };
  }
  const vault = await resolveActingCharacterVault(context);
  if (!vault) {
    return {
      ok: false,
      error: 'No database-backed character vault is linked to the acting character',
    };
  }
  return { ok: true, vault };
}

async function findExistingPhotosLinkBySha(
  mountPointId: string,
  sha256: string,
  deletedLinkIds: readonly string[]
): Promise<{ id: string; relativePath: string; createdAt: string } | null> {
  const repos = getRepositories();
  const links = await repos.docMountFileLinks.findByMountPointId(mountPointId);
  const collision = links.find(
    l => l.sha256 === sha256 && isPhotosRelativePath(l.relativePath) && !deletedLinkIds.includes(l.id)
  );
  if (!collision) return null;
  return {
    id: collision.id,
    relativePath: collision.relativePath,
    createdAt: collision.createdAt,
  };
}

export async function handleKeepImage(
  input: KeepImageInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: KeepImageOutput; error?: string; formattedText?: string }> {
  const resolved = await requireActingCharacterVault(context, 'keep_image');
  if (!resolved.ok) {
    return { success: false, error: resolved.error };
  }
  const vault = resolved.vault;

  const source = await resolveStoredFile(input.uuid, getRepositories(), { fromText: true });
  if (source && await storedPictureClosedToCaller(source.link, context)) {
    // The same words saveImageToAlbum uses for a picture that is not there.
    return { success: false, error: `Image not found: ${input.uuid}` };
  }

  try {
    // An autonomous room's turn calls this in the job child.
    const saved = await saveImageToAlbumInParent({
      mountPointId: vault.mountPointId,
      fileId: input.uuid,
      idFromText: true,
      caption: input.caption ?? null,
      tags: input.tags ?? [],
      chatId: context.chatId ?? null,
      attribution: {
        name: vault.characterName,
        id: vault.characterId,
        role: 'character',
      },
    });

    const result: KeepImageOutput = {
      success: true,
      mount_point: saved.mountPointName,
      relative_path: saved.relativePath,
      link_id: saved.linkId,
      kept_at: saved.keptAt,
      file_id: saved.fileId,
      sha256: saved.sha256,
    };
    const formattedCaption = input.caption ? ` ("${input.caption}")` : '';
    return {
      success: true,
      result,
      formattedText: `Kept image ${saved.fileId} as [${saved.mountPointName}] ${saved.relativePath}${formattedCaption}`,
    };
  } catch (err) {
    if (err instanceof SaveImageToAlbumError) {
      // Preserve the original keep_image wording so existing LLM behaviour
      // and any tests that match against the error string still pass.
      if (err.code === 'ALREADY_SAVED' && err.existingRelativePath && err.existingCreatedAt) {
        return {
          success: false,
          error: `Image already kept by ${vault.characterName} on ${err.existingCreatedAt} as ${err.existingRelativePath}`,
        };
      }
      return { success: false, error: err.message };
    }
    throw err;
  }
}

interface VisiblePhotoVault {
  characterId: string;
  characterName: string;
  mountPointId: string;
  mountPointName: string;
}

/** The albums `list_images` covers, and how many of the others' could not be read. */
async function collectVisiblePhotoVaults(
  context: DocEditToolContext,
  selfVault: ResolvedCharacterVault
): Promise<{ vaults: VisiblePhotoVault[]; unread: number }> {
  const vaults: VisiblePhotoVault[] = [{
    characterId: selfVault.characterId,
    characterName: selfVault.characterName,
    mountPointId: selfVault.mountPointId,
    mountPointName: selfVault.mountPointName,
  }];

  // The doc tools' rule for another character's vault, through the doc tools'
  // own helpers: the chat has Shared Vaults on (`collectPeerCharacterIdsForReads`)
  // and the READING character has system transparency
  // (`actingCharacterIsOpaqueToVaults`). A peer's own transparency setting
  // plays no part — it governs what that peer may see, not who may see them.
  if (await actingCharacterIsOpaqueToVaults(context)) {
    logger.debug('list_images: acting character is opaque to vaults; listing their own album only', {
      characterId: context.characterId,
    });
    return { vaults, unread: 0 };
  }
  const peerIds = await collectPeerCharacterIdsForReads(context);

  const repos = getRepositories();
  let unread = 0;
  for (const peerId of peerIds) {
    try {
      const peer = await repos.characters.findById(peerId);
      if (!peer) continue;
      const peerVault = await getCharacterVaultStore(peerId);
      if (!peerVault) continue;
      vaults.push({
        characterId: peer.id,
        characterName: peer.name,
        mountPointId: peerVault.mountPointId,
        mountPointName: peerVault.mountPointName,
      });
    } catch (error) {
      unread++;
      logger.warn('list_images: a peer album could not be read; listing the others', { peerId, error: getErrorMessage(error) });
    }
  }
  logger.debug('list_images: peer albums admitted by Shared Vaults', {
    characterId: context.characterId,
    peerCount: vaults.length - 1,
    unread,
  });
  return { vaults, unread };
}

function buildListedImage(
  link: DocMountFileLinkWithContent,
  vault: VisiblePhotoVault,
  generationPromptExcerpt: string,
  relevanceScore?: number
): ListedImage {
  const meta = parseKeptImageFrontmatter(link.extractedText ?? null);
  const listed: ListedImage = {
    uuid: link.id,
    relative_path: link.relativePath,
    mount_point: vault.mountPointName,
    linked_by: meta.linkedBy,
    linked_by_id: meta.linkedById,
    kept_at: link.createdAt,
    caption: meta.caption,
    tags: meta.tags,
    generation_prompt_excerpt: generationPromptExcerpt,
  };
  if (relevanceScore !== undefined) {
    listed.relevance_score = relevanceScore;
  }
  return listed;
}

/**
 * Whether an album entry is closed to characters: neither named nor counted. An
 * album is in a vault, which is kept in the database, so its row is the answer.
 */
function isClosedInAlbum(link: Pick<DocMountFileLinkWithContent, 'id' | 'allowCharacterRead'>): boolean {
  if (link.allowCharacterRead !== false) return false;
  logger.debug('Picture tools: an album entry is closed to characters; left out', { linkId: link.id });
  return true;
}

function matchesTagFilter(linkTags: string[], filter: string[] | undefined): boolean {
  if (!filter || filter.length === 0) return true;
  const lowered = new Set(linkTags.map(t => t.toLowerCase()));
  return filter.some(f => lowered.has(f.toLowerCase()));
}

function matchesSavedByFilter(
  meta: { linkedBy: string | null; linkedById: string | null },
  filter: string | undefined
): boolean {
  if (!filter) return true;
  const f = filter.toLowerCase();
  return (
    (meta.linkedBy?.toLowerCase() === f) ||
    (meta.linkedById?.toLowerCase() === f)
  );
}

function extractPromptExcerpt(extractedText: string | null | undefined): string {
  if (!extractedText) return '';
  // Body starts with "## Original prompt\n\n<prompt>\n\n..."; pluck the
  // paragraph between the heading and the next blank line / heading.
  const match = extractedText.match(/##\s+Original prompt\s*\n+([^\n][^\n]*(?:\n[^\n#][^\n]*)*)/);
  if (!match) return '';
  const para = match[1].trim();
  return truncateText(para, 200, { trimEnd: true });
}

export function handleListImages(
  input: ListImagesInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: ListImagesOutput; error?: string; formattedText?: string }> {
  return withStrictRepositoryFailures(() => listImages(input, context));
}

async function listImages(
  input: ListImagesInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: ListImagesOutput; error?: string; formattedText?: string }> {
  const resolved = await requireActingCharacterVault(context, 'list_images');
  if (!resolved.ok) {
    return { success: false, error: resolved.error };
  }
  const selfVault = resolved.vault;

  const { vaults, unread } = await collectVisiblePhotoVaults(context, selfVault);
  const unreadNote = unread > 0 ? `\n(${unread} other album${unread === 1 ? '' : 's'} could not be read.)` : '';
  const vaultByMountPoint = new Map(vaults.map(v => [v.mountPointId, v]));
  const mountPointIds = vaults.map(v => v.mountPointId);

  const limit = Math.max(1, Math.min(input.limit ?? 20, 100));
  const offset = Math.max(0, input.offset ?? 0);

  const repos = getRepositories();
  const trimmedQuery = input.query?.trim() ?? '';
  const tagsFilter = input.tags;
  const savedByFilter = input.saved_by;

  let searchNote = '';

  // Branch 1: semantic search across the visible vaults' photos/ folders.
  if (trimmedQuery.length > 0) {
    try {
      const embeddingResult = await generateEmbeddingForUser(trimmedQuery);
      const overscan = Math.max(limit * 3, 30);
      const hits = await searchDocumentChunks(embeddingResult.embedding, {
        mountPointIds,
        pathPrefix: `${PHOTOS_FOLDER}/`,
        limit: overscan,
        minScore: 0.3,
        query: trimmedQuery,
        applyLiteralPhraseBoost: true,
      });

      // One entry per album path, not per stored file: two copies of a picture
      // share their file, and one of them may be a copy deleted this turn,
      // whose search row would hide the one kept again (#1106).
      const bestByPath = new Map<string, { score: number; mountPointId: string; relativePath: string }>();
      for (const hit of hits) {
        const pathKey = `${hit.mountPointId}\u0000${foldStorePath(hit.relativePath)}`;
        const existing = bestByPath.get(pathKey);
        if (!existing || hit.score > existing.score) {
          bestByPath.set(pathKey, {
            score: hit.score,
            mountPointId: hit.mountPointId,
            relativePath: hit.relativePath,
          });
        }
      }

      const matched: ListedImage[] = [];
      for (const entry of bestByPath.values()) {
        const vault = vaultByMountPoint.get(entry.mountPointId);
        if (!vault) continue;
        const link = await repos.docMountFileLinks.findByMountPointAndPath(
          entry.mountPointId,
          entry.relativePath
        );
        if (!link) continue;
        if (!isPhotosRelativePath(link.relativePath) || isClosedInAlbum(link)) continue;
        const meta = parseKeptImageFrontmatter(link.extractedText ?? null);
        if (!matchesTagFilter(meta.tags, tagsFilter)) continue;
        if (!matchesSavedByFilter(meta, savedByFilter)) continue;
        const excerpt = extractPromptExcerpt(link.extractedText);
        matched.push(buildListedImage(link, vault, excerpt, entry.score));
      }

      matched.sort((a, b) => (b.relevance_score ?? 0) - (a.relevance_score ?? 0));
      const total = matched.length;
      const page = matched.slice(offset, offset + limit);
      const hasMore = offset + limit < total;

      const result: ListImagesOutput = { images: page, total, has_more: hasMore };
      const formatted = page.length === 0
        ? `No images matched query "${trimmedQuery}".`
        : page.map(img => formatListedImageLine(img)).join('\n');
      return { success: true, result, formattedText: formatted + unreadNote };
    } catch (err) {
      const msg = toolErrorMessage(err);
      logger.warn('list_images semantic branch failed; falling back to listing', {
        error: getErrorMessage(err),
        characterId: context.characterId,
      });
      // Fall through to the listing branch on embedding/search failure.
      searchNote = `\n(The images could not be searched for "${trimmedQuery}"; this is every image, newest first.)`;
    }
  }

  // Branch 2: plain listing of photos/ across visible vaults.
  const candidates: Array<{ link: DocMountFileLinkWithContent; vault: VisiblePhotoVault }> = [];
  for (const vault of vaults) {
    const links = await repos.docMountFileLinks.findByMountPointId(vault.mountPointId);
    for (const link of links) {
      if (!isPhotosRelativePath(link.relativePath) || isClosedInAlbum(link)) continue;
      candidates.push({ link, vault });
    }
  }

  candidates.sort((a, b) => b.link.createdAt.localeCompare(a.link.createdAt));

  const filtered: ListedImage[] = [];
  const listedLinks: DocMountFileLinkWithContent[] = [];
  for (const { link, vault } of candidates) {
    const meta = parseKeptImageFrontmatter(link.extractedText ?? null);
    if (!matchesTagFilter(meta.tags, tagsFilter)) continue;
    if (!matchesSavedByFilter(meta, savedByFilter)) continue;
    const excerpt = extractPromptExcerpt(link.extractedText);
    filtered.push(buildListedImage(link, vault, excerpt));
    listedLinks.push(link);
  }

  // The list quotes what is kept with each picture.
  await noteFileText(listedLinks.slice(offset, offset + limit), 'list_images');
  const total = filtered.length;
  const page = filtered.slice(offset, offset + limit);
  const hasMore = offset + limit < total;

  const result: ListImagesOutput = { images: page, total, has_more: hasMore };
  const formatted = page.length === 0
    ? 'No images saved yet.'
    : page.map(img => formatListedImageLine(img)).join('\n') + searchNote;
  return { success: true, result, formattedText: formatted + unreadNote };
}

function formatListedImageLine(img: ListedImage): string {
  const score = img.relevance_score !== undefined ? ` [score ${img.relevance_score.toFixed(2)}]` : '';
  const tags = img.tags.length > 0 ? ` [${img.tags.join(', ')}]` : '';
  const caption = img.caption ? `: ${captionLine(img.caption)}` : '';
  return `  ${img.uuid}  ${img.relative_path}  (kept by ${img.linked_by ?? 'unknown'})${score}${tags}${caption}`;
}

export function handleShowImage(
  input: ShowImageInput,
  context: DocEditToolContext
): Promise<{
  success: boolean;
  result?: AttachedImageDescriptor[];
  error?: string;
  formattedText?: string;
}> {
  return withStrictRepositoryFailures(() => showImage(input, context));
}

async function showImage(
  input: ShowImageInput,
  context: DocEditToolContext
): Promise<{
  success: boolean;
  result?: AttachedImageDescriptor[];
  error?: string;
  formattedText?: string;
}> {
  const resolved = await requireActingCharacterVault(context, 'show_image');
  if (!resolved.ok) {
    return { success: false, error: resolved.error };
  }
  const vault = resolved.vault;

  const repos = getRepositories();

  // The uuid names a stored file (`resolveStoredFile`, from the model's text).
  // An album picture is shown as itself. Anything else — a generate_image
  // result, an upload, an older `files.id` — is shown through the copy kept
  // in *this* character's album, found by its bytes. In an autonomous room a
  // copy deleted, or moved out of the album, earlier in the turn still has its
  // row there until the turn commits; it does not count, so a picture kept again is shown by its new copy (#1100).
  const named = await resolveStoredFile(input.uuid, repos, { fromText: true });
  let link: DocMountFileLinkWithContent | null = named?.link ?? null;
  const leavingLinkIds = await linksLeavingAlbum(vault.mountPointId);
  if (named && (!isPhotosRelativePath(named.link.relativePath) || leavingLinkIds.includes(named.linkId))) {
    const collision = await findExistingPhotosLinkBySha(vault.mountPointId, named.link.sha256, leavingLinkIds);
    link = collision ? await repos.docMountFileLinks.findByIdWithContent(collision.id) : null;
    logger.debug('show_image looked for a kept copy of a picture that is not in the album itself', {
      uuid: input.uuid,
      via: named.via,
      keptLinkId: link?.id ?? null,
      leaving: leavingLinkIds.length,
    });
  }

  if (!link || isClosedInAlbum(link)) {
    return {
      success: false,
      error:
        `No kept image found for uuid ${input.uuid} in ${vault.characterName}'s vault. show_image only shows images that are already in your own album.` +
        toolHint(context.offer, 'keep_image', ' To save this image there, call keep_image with this uuid; you can then show it.') +
        toolHint(context.offer, 'describe_image', ' To be told what the image depicts, call describe_image with this uuid; that does not need the image to be in your album.'),
    };
  }

  // Attach is scoped to the caller's own vault. Cross-character attach
  // requires that character to keep_image first into their own album.
  if (link.mountPointId !== vault.mountPointId) {
    return {
      success: false,
      error:
        `Image ${link.id} is in another character's album, and only images in your own can be shown.` +
        toolHint(context.offer, 'keep_image', ' Call keep_image with this uuid to save it to your own, then show it.'),
    };
  }

  const meta = parseKeptImageFrontmatter(link.extractedText ?? null);
  const filename = basenameOfRelativePath(link.relativePath);
  const filepath = buildMountBlobUrl(link.mountPointId, link.relativePath);

  // Width/height are the link meta's (refactor 4.17 Phase 8 part 2): this
  // link's own, else another link's to the same bytes, so the chat UI can lay
  // out the bubble.
  let width: number | undefined;
  let height: number | undefined;
  try {
    const records = await findStoredFilesBySha256(link.sha256, repos);
    const measured = records.find((record) => record.linkId === link.id && record.meta?.width != null)
      ?? records.find((record) => record.meta?.width != null);
    if (measured?.meta?.width != null) width = measured.meta.width;
    if (measured?.meta?.height != null) height = measured.meta.height;
    logger.debug('show_image read the picture\'s dimensions from link meta', { linkId: link.id, from: measured?.linkId ?? null });
  } catch {
    /* best effort — descriptors without dimensions still render */
  }

  const descriptor: AttachedImageDescriptor = {
    id: link.id,
    filename,
    filepath,
    mimeType: link.originalMimeType ?? 'application/octet-stream',
    size: link.fileSizeBytes,
    width,
    height,
    sha256: link.sha256,
  };

  logger.info('Attached kept image', {
    linkId: link.id,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    characterId: vault.characterId,
  });

  if (meta.caption) await noteFileText([link], 'show_image');
  const captionFragment = meta.caption ? ` ("${captionLine(meta.caption)}")` : '';
  const tagsFragment = meta.tags.length > 0 ? ` [${meta.tags.join(', ')}]` : '';
  return {
    success: true,
    result: [descriptor],
    formattedText: `Attached ${filename} kept by ${meta.linkedBy ?? vault.characterName}${captionFragment}${tagsFragment}`,
  };
}

// ============================================================================
// describe_image — the looking verb.
//
// Resolves any handle a character might be holding (image-v2 file uuid,
// generate_image id, Librarian catalogue handle, or an album link uuid) to a
// stored file and its meta, then answers with the best description available — the prompt
// that generated it, else the description on file — spending a vision call
// only when there is neither. `look: true` (#661) answers what the picture
// actually shows instead, with the prompt beside it as what was requested. See bug 92 for why this exists: the
// photo tools were all custodial, so models reached for show_image to look
// at things and were told to file them instead.
// ============================================================================

/** What describe_image reads about a picture: its link, and where its provenance comes from. */
interface DescribableImage {
  linkId: string;
  link: DocMountFileLinkWithContent;
  /** The meta the account comes from: the link's own when it is an IMAGE, else another link's to the same bytes. */
  meta: DocMountLinkMeta;
  /** What is on file as a description: the provenance link's caption (else, for a file stored before part 2, its row's). */
  storedDescription?: string;
}

/**
 * Resolve a describe_image uuid to the stored file it names
 * (`resolveStoredFile`, from the model's text) and the meta that describes
 * it: the link's own when it is an IMAGE (refactor 4.17 Phase 8 part 2:
 * whether or not a `files` row describes it), else the meta of another link
 * to the same bytes (an IMAGE one first), as the "sister row" by sha256 was.
 * Album membership is deliberately NOT required — a character may want to
 * look at an image they have not filed, which was the whole trap.
 */
async function resolveDescribableImage(uuid: string): Promise<DescribableImage | null> {
  const repos = getRepositories();
  const resolved = await resolveStoredFile(uuid, repos, { fromText: true });
  if (!resolved) {
    logger.debug('describe_image uuid names no stored file', { uuid });
    return null;
  }

  const own = (await repos.docMountLinkMeta.findByLinkIds([resolved.linkId])).get(resolved.linkId);
  let meta: DocMountLinkMeta | undefined = own?.category === 'IMAGE' ? own : undefined;
  let provenanceLink: DocMountFileLinkWithContent = resolved.link;
  if (!meta && resolved.link.sha256) {
    const sisters = (await findStoredFilesBySha256(resolved.link.sha256, repos))
      .filter((record): record is typeof record & { meta: DocMountLinkMeta } => !!record.meta);
    const sister = sisters.find((record) => record.meta.category === 'IMAGE') ?? sisters[0];
    if (sister) {
      meta = sister.meta;
      provenanceLink = sister.link;
    }
  }
  if (!meta) {
    logger.debug('describe_image found the picture but no meta describing it', { uuid, linkId: resolved.linkId });
    return null;
  }
  // What is on file is the provenance link's caption, as it was the
  // provenance row's description; an album copy's own caption is a keeper's
  // note, not a description.
  const storedDescription = storedFileCaption(provenanceLink)?.trim() || undefined;
  logger.debug('describe_image resolved the picture', {
    uuid,
    linkId: resolved.linkId,
    provenanceLinkId: provenanceLink.id,
    hasStoredDescription: !!storedDescription,
  });
  return { linkId: resolved.linkId, link: resolved.link, meta, storedDescription };
}

export async function handleDescribeImage(
  input: DescribeImageInput,
  context: DocEditToolContext
): Promise<{
  success: boolean;
  result?: DescribeImageOutput;
  error?: string;
  formattedText?: string;
}> {
  const resolvedFound = await withStrictRepositoryFailures(() => resolveDescribableImage(input.uuid));
  const found = resolvedFound && await storedPictureClosedToCaller(resolvedFound.link, context) ? null : resolvedFound;
  if (!found) {
    return {
      success: false,
      error:
        `No image found for uuid ${input.uuid}. Use the uuid from the Librarian's upload announcement.` +
        toolHint(context.offer, 'generate_image', ' The id that generate_image returned works too.') +
        toolHint(context.offer, 'list_images', ' For a picture in your album, take the uuid from list_images.'),
    };
  }
  const { link, meta } = found;
  const filename = storedFileNameOf(link);
  const mimeType = storedMimeTypeOf(link);
  if (!mimeType.startsWith('image/')) {
    return {
      success: false,
      error: `${filename} is not an image (${mimeType}).`,
    };
  }

  await noteFileText([link], 'describe_image');

  // The picture's id is its link's (refactor 4.17, Phase 3).
  const base = {
    file_id: found.linkId,
    filename,
    mime_type: mimeType,
    width: meta.width ?? undefined,
    height: meta.height ?? undefined,
  };

  const respond = (
    description: string,
    source: DescribeImageOutput['source'],
    extras: { storedDescription?: string; generationPrompt?: string } = {}
  ) => {
    const { storedDescription, generationPrompt } = extras;
    logger.info('Described image for character', {
      linkId: found.linkId,
      characterId: context.characterId,
      source,
      look: !!input.look,
      descriptionLength: description.length,
      hasStoredDescription: Boolean(storedDescription),
      hasGenerationPrompt: Boolean(generationPrompt),
    });
    let formattedText: string;
    if (generationPrompt) {
      formattedText = `${filename}:\n\nSeen: ${description}\n\nRequested (the prompt that generated it): ${generationPrompt}`;
    } else if (storedDescription) {
      formattedText = `${filename}:\n\n${description}\n\nOn file: ${storedDescription}`;
    } else {
      formattedText = `${filename}:\n\n${description}`;
    }
    return {
      success: true,
      result: {
        ...base,
        description,
        source,
        ...(storedDescription ? { stored_description: storedDescription } : {}),
        ...(generationPrompt ? { generation_prompt: generationPrompt } : {}),
      },
      formattedText,
    };
  };

  const stored = found.storedDescription;
  const prompt = meta.generationRevisedPrompt?.trim() || meta.generationPrompt?.trim() || undefined;
  const repos = getRepositories();
  const { autoDescribeChatImageAttachment } = await import('@/lib/photos/auto-describe-attachment');
  const describeFailed = (skipReason: string | undefined) => ({
    success: false,
    error: skipReason === 'store-shut'
      ? `${filename} has no description yet, and it is kept in a place that cannot be changed right now, so none could be saved. It was not looked at. Do not try again in this turn; its owner can see the reason in the Scriptorium.`
      : `Could not describe ${filename}: the vision describer produced nothing (${skipReason ?? 'unknown reason'}). Check Settings → Chat → Image Description Profile.`,
  });

  // look: true (#661) — what the picture actually shows, kept apart from what
  // was requested. A description on file that is not a label is reused (an
  // earlier look, an upload's auto-description, an operator's caption);
  // otherwise one vision call, through the same describer as step 3 below.
  if (input.look) {
    if (stored && !isDescriptionLabel(stored)) {
      logger.debug('describe_image look: reusing the stored description', { linkId: found.linkId });
      return respond(stored, 'stored-description', { generationPrompt: prompt });
    }

    // With nothing on file the result is saved, so the next look is free.
    // A label is never overwritten, so a labelled picture is looked at
    // again each time.
    const labelled = !!stored;
    logger.debug('describe_image look: asking the vision model', { linkId: found.linkId, labelled });
    let result = await autoDescribeChatImageAttachment({
      linkId: found.linkId,
      askedFor: true,
      userId: context.userId,
      repos,
      chatId: context.chatId ?? null,
      freshLook: true,
      save: !labelled,
    });

    if (!result.description && result.skipReason === 'already-described') {
      // The resolved link carries a caption of its own (or another writer
      // just set one): reuse it unless it is a label, which is looked past.
      const [again] = await findStoredFilesByLinkIds([found.linkId], repos);
      const fresh = again ? storedFileCaption(again.link)?.trim() : undefined;
      logger.debug('describe_image look: the link already has a caption', {
        linkId: found.linkId,
        isLabel: isDescriptionLabel(fresh),
      });
      if (fresh && !isDescriptionLabel(fresh)) {
        return respond(fresh, 'stored-description', { generationPrompt: prompt });
      }
      result = await autoDescribeChatImageAttachment({
        linkId: found.linkId,
        askedFor: true,
        userId: context.userId,
        repos,
        chatId: context.chatId ?? null,
        freshLook: true,
        save: false,
      });
    }

    if (result.description) return respond(result.description, 'vision-call', { generationPrompt: prompt });
    return describeFailed(result.skipReason);
  }

  // 1. Quilltap generated it, so the prompt that made it is the most faithful
  //    account available, and free. It outranks whatever sits in `description`
  //    because that column has held labels rather than descriptions ("Story
  //    background for: <title>", bug 132) — and an import from an older export
  //    can still carry one. Same ordering as `runGenerateImageDescription`
  //    (`lib/chat/file-attachment-fallback.ts`). A stored description is not
  //    thrown away: it rides along as `stored_description`. `look: true`
  //    (above) is how a model asks what the picture actually shows.
  if (prompt) return respond(prompt, 'generation-prompt', { storedDescription: stored });

  // 2. A description stored at upload time — the common case for uploads, and
  //    also free.
  if (stored) return respond(stored, 'stored-description');

  // 3. Nothing on file: describe it now. This persists onto the link and the
  //    other blank links to its bytes, so the next caller lands in case 2.
  const result = await autoDescribeChatImageAttachment({
    linkId: found.linkId,
    askedFor: true,
    userId: context.userId,
    repos,
    chatId: context.chatId ?? null,
  });

  if (result.description) return respond(result.description, 'vision-call');

  // `already-described` means another writer won the race between our read
  // and this call — re-read rather than reporting a failure.
  if (result.skipReason === 'already-described') {
    const [again] = await findStoredFilesByLinkIds([found.linkId], repos);
    const fresh = again ? storedFileCaption(again.link)?.trim() : undefined;
    logger.debug('describe_image re-read the caption another writer set', { linkId: found.linkId, found: !!fresh });
    if (fresh) return respond(fresh, 'stored-description');
  }

  return describeFailed(result.skipReason);
}
