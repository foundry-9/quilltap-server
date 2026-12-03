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

export async function chunkAndInsertExtractedText(
  input: ChunkAndInsertInput
): Promise<ChunkAndInsertOutput> {
  const { linkId, mountPointId, relativePath, extractedText, repos } = input;
  const trimmed = extractedText?.trim() ?? '';
  const chunks = trimmed.length === 0 ? [] : chunkDocument(extractedText);
  const plainTextLength = trimmed.length === 0 ? 0 : extractedText.length;

  await withIndexPathLock(mountPointId, relativePath, async () => {
    await repos.docMountChunks.replaceForLink(linkId, mountPointId, chunks);
    await repos.docMountFileLinks.update(linkId, { plainTextLength });
  });

  logger.debug('Chunked a link\'s extracted text', {
    mountPointId,
    relativePath,
    linkId,
    chunks: chunks.length,
    plainTextLength,
  });
  return { chunksCreated: chunks.length, plainTextLength };
}
