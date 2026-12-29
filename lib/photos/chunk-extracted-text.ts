/**
 * Shared helper for writing per-link `extractedText` into the chunk table.
 *
 * The mount-index auto-chunker (`reindexSingleFile`) dispatches by file
 * extension. A kept image is a `.webp` / `.png` link whose extractedText is
 * a Markdown document, so the auto-chunker won't pick it up. Callers that
 * write extractedText directly into a link must therefore re-chunk it
 * themselves.
 *
 * It is an indexer like any other: the link's chunks are replaced, and its
 * `chunkCount` set, by `docMountChunks.replaceForLink` in one transaction,
 * behind `withIndexPathLock(mountPointId, relativePath)`, so it never
 * interleaves with another pass over the same file. `plainTextLength` is
 * recorded after.
 *
 * @module photos/chunk-extracted-text
 */

import { chunkDocument } from '@/lib/mount-index/chunker';
import { withIndexPathLock } from '@/lib/mount-index/index-path-lock';
import { logger } from '@/lib/logger';
import type { getRepositories } from '@/lib/database/repositories';

export interface ChunkAndInsertInput {
  linkId: string;
  mountPointId: string;
  /** The link's path in its store: the key the indexing lock is taken on. */
  relativePath: string;
  extractedText: string;
  repos: ReturnType<typeof getRepositories>;
}

export interface ChunkAndInsertOutput {
  chunksCreated: number;
  plainTextLength: number;
}

/** What became of a picture's text ({@link rechunkPictureText}). */
export type PictureTextOutcome = 'chunked' | 'no-text' | 'has-chunks';

/**
 * Make the chunks of the text a picture's link holds (an album's record, a
 * description) from that text, for a pass that finds pictures and did not write
 * their text: no indexer reads a picture's type. The link is read behind the
 * file's indexing lock. One that has chunks is left alone unless `force`.
 */
export async function rechunkPictureText(
  link: { id: string; mountPointId: string; relativePath: string },
  repos: ReturnType<typeof getRepositories>,
  { force = false }: { force?: boolean } = {},
): Promise<PictureTextOutcome> {
  const outcome = await withIndexPathLock(link.mountPointId, link.relativePath, async (): Promise<PictureTextOutcome> => {
    const now = await repos.docMountFileLinks.findByIdWithContent(link.id);
    if (!now?.extractedText?.trim()) return 'no-text';
    if (now.chunkCount > 0 && !force) return 'has-chunks';
    await writeTextChunks(link.id, now.mountPointId, now.extractedText, repos);
    return 'chunked';
  });
  logger.debug('Looked at the text of a picture for its chunks', {
    linkId: link.id, mountPointId: link.mountPointId, relativePath: link.relativePath, force, outcome,
  });
  return outcome;
}

/** Replace a link's chunks with those of `text`. Behind the file's indexing lock. */
async function writeTextChunks(
  linkId: string,
  mountPointId: string,
  text: string,
  repos: ReturnType<typeof getRepositories>,
): Promise<ChunkAndInsertOutput> {
  const isEmpty = text.trim().length === 0;
  const chunks = isEmpty ? [] : chunkDocument(text);
  const plainTextLength = isEmpty ? 0 : text.length;
  await repos.docMountChunks.replaceForLink(linkId, mountPointId, chunks);
  await repos.docMountFileLinks.update(linkId, { plainTextLength });
  return { chunksCreated: chunks.length, plainTextLength };
}

export async function chunkAndInsertExtractedText(
  input: ChunkAndInsertInput
): Promise<ChunkAndInsertOutput> {
  const { linkId, mountPointId, relativePath, extractedText, repos } = input;
  const written = await withIndexPathLock(mountPointId, relativePath, () =>
    writeTextChunks(linkId, mountPointId, extractedText ?? '', repos));

  logger.debug('Chunked a link\'s extracted text', {
    mountPointId,
    relativePath,
    linkId,
    chunks: written.chunksCreated,
    plainTextLength: written.plainTextLength,
  });
  return written;
}
