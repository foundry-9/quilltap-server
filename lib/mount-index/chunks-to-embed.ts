/**
 * Which document chunks may have a search vector: the one answer to it.
 *
 * A chunk may when all of this holds:
 * - its store is switched on and not being converted, and its folder, if it has
 *   one, is there ({@link storeTakesVectors});
 * - its file's policy allows embedding, and it is no theme draft's file
 *   (`Themes/` in Quilltap General), since a theme is not knowledge;
 * - where the file is on disk, the indexed text is what the disk holds, and the
 *   file on disk does not ask to be left out (`indexedTextOnDisk`).
 *
 * Whoever queues embedding jobs for document chunks asks {@link chunksToEmbed}
 * or {@link linksByEmbedding}, which go by the index alone. The job asks
 * {@link askToEmbed}, which asks everything, before it calls the provider and
 * again before it stores the vector. The job's answer is the one that counts.
 *
 * **Declining to send is one thing, deleting a vector another.** Only a chunk that
 * the index says is closed loses the vector it has. A store that is off or away, a
 * file that changed or is gone, and a damaged record cost nothing: the scan
 * replaces or removes what has to go, but for an upload kept beside a closed file on disk, whose own text is open and whose vector stays.
 *
 * Everything here throws when it cannot read what it needs: "could not read" is
 * never "allowed".
 *
 * @module mount-index/chunks-to-embed
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountChunk, DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { themeDraftPathTester } from '@/lib/themes/drafts/location';
import { checkBasePathAvailability } from './base-path-availability';
import { indexedTextOnDisk } from './unindexed-file-policy';

const logger = createServiceLogger('MountIndex:ChunksToEmbed');

/** Whether work on the text of a store may go on: it is switched on and not being converted. */
export const storeIsOpenForWork = (store: Pick<DocMountPoint, 'enabled' | 'conversionStatus'>): boolean =>
  store.enabled && store.conversionStatus !== 'converting' && store.conversionStatus !== 'deconverting';

/** Whether the chunks of a store can be given vectors: {@link storeIsOpenForWork}, and the folder of a folder-backed one is there. */
export async function storeTakesVectors(
  store: Pick<DocMountPoint, 'id' | 'enabled' | 'conversionStatus' | 'mountType' | 'basePath'>,
): Promise<boolean> {
  return storeIsOpenForWork(store) && await folderIsThere(store);
}

async function folderIsThere(store: Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>): Promise<boolean> {
  if (store.mountType === 'database') return true;
  const folder = await checkBasePathAvailability(store.basePath);
  if (!folder.available) logger.debug('The folder of a store is away', { mountPointId: store.id, reason: folder.reason });
  return folder.available;
}

/** The rule for the files of one store, by what the index says of them. */
async function embeddingRuleOf(
  mountPointId: string,
): Promise<(link: Pick<DocMountFileLinkWithContent, 'allowEmbed' | 'relativePath'>) => boolean> {
  const isDraftPath = await themeDraftPathTester(mountPointId);
  return (link) => link.allowEmbed !== false && !isDraftPath(link.relativePath);
}

/** The links of a store, by whether their chunks may have a vector. `unread` is of the links that cannot say. */
export interface LinksByEmbedding {
  open: Set<string>;
  closed: Set<string>;
  unread: Set<string>;
}

export async function linksByEmbedding(mountPointId: string): Promise<LinksByEmbedding> {
  return withStrictRepositoryFailures(async () => {
    const mayEmbed = await embeddingRuleOf(mountPointId);
    const { links, unread } = await getRepositories().docMountFileLinks.findEmbeddingFlagsWithUnread(mountPointId);
    const open = new Set<string>();
    const closed = new Set<string>();
    for (const link of links) (mayEmbed(link) ? open : closed).add(link.id);
    if (unread.length > 0) {
      logger.warn('Files of a store have a damaged or missing record; their chunks get no vector and keep the one they have', {
        mountPointId, unreadCount: unread.length, unread: unread.slice(0, 20),
      });
    }
    return { open, closed, unread: new Set(unread) };
  });
}

/**
 * These chunks of one store, by whether their file lets them have a vector. One
 * read of the store's links, however many chunks. A chunk with no link at all is
 * `unread` too. Whether the store is open for work is the caller's question.
 */
export async function chunksToEmbed<T extends Pick<DocMountChunk, 'linkId'>>(
  mountPointId: string,
  chunks: readonly T[],
): Promise<{ open: T[]; closed: T[]; unread: T[] }> {
  const sorted = { open: [] as T[], closed: [] as T[], unread: [] as T[] };
  if (chunks.length === 0) return sorted;
  const links = await linksByEmbedding(mountPointId);
  for (const chunk of chunks) {
    sorted[links.open.has(chunk.linkId) ? 'open' : links.closed.has(chunk.linkId) ? 'closed' : 'unread'].push(chunk);
  }
  logger.debug('Asked which chunks of a store may be embedded', {
    mountPointId, open: sorted.open.length, closed: sorted.closed.length, unread: sorted.unread.length,
  });
  return sorted;
}

/** Why a chunk gets no vector, or `open` when it may have one. */
export type EmbeddingAnswer =
  | 'open'
  /** The index says that the file is not embedded. The one answer that costs the chunk its vector. */
  | 'closed'
  /** Switched off, or being converted. */
  | 'store-not-open'
  | 'folder-away'
  /** The link or its content row is damaged or missing. */
  | 'no-record'
  /** The disk is ahead of the index, or cannot tell (`indexedTextOnDisk`). */
  | 'file-changed' | 'file-gone' | 'file-closed-on-disk' | 'file-unknown';

const ANSWER_OF_DISK = {
  current: 'open', changed: 'file-changed', gone: 'file-gone', closed: 'file-closed-on-disk', unknown: 'file-unknown',
} as const satisfies Record<Awaited<ReturnType<typeof indexedTextOnDisk>>, EmbeddingAnswer>;

/** Whether this chunk may have a vector, asked of its store, its file's policy and the disk. */
export async function askToEmbed(chunk: Pick<DocMountChunk, 'linkId' | 'mountPointId'>): Promise<EmbeddingAnswer> {
  return withStrictRepositoryFailures(async () => {
    const repos = getRepositories();
    const store = await repos.docMountPoints.findById(chunk.mountPointId);
    if (!store) return 'no-record';
    if (!storeIsOpenForWork(store)) return 'store-not-open';
    const { links: [flags] } = await repos.docMountFileLinks.findEmbeddingFlagsWithUnread(store.id, { linkId: chunk.linkId });
    if (!flags) return 'no-record';
    if (!(await embeddingRuleOf(store.id))(flags)) return 'closed';
    if (store.mountType === 'database') return 'open';
    const link = await repos.docMountFileLinks.findByIdWithContent(chunk.linkId);
    if (!link) return 'no-record';
    if (!(await folderIsThere(store))) return 'folder-away';
    const answer = ANSWER_OF_DISK[await indexedTextOnDisk(store, link)];
    // A folder that went away in between makes a file look gone.
    return answer === 'file-gone' && !(await folderIsThere(store)) ? 'folder-away' : answer;
  });
}

/**
 * Take from chunks that the index says are closed the vector they still have, and
 * their embedding status. The text stays, and a pass queues the chunk when its
 * file opens.
 *
 * `readAt` is a time before the chunks were read. A vector stored since is kept,
 * with its status: in a job these writes land when the job commits.
 */
export async function dropVectorsOfClosedChunks(
  chunks: readonly Pick<DocMountChunk, 'id' | 'mountPointId' | 'updatedAt' | 'embedding'>[],
  readAt: string,
): Promise<void> {
  if (chunks.length === 0) return;
  const repos = getRepositories();
  const withVector = chunks
    .filter((chunk) => chunk.embedding && chunk.embedding.length > 0)
    .map(({ id, mountPointId, updatedAt }) => ({ id, mountPointId, updatedAt }));
  if (withVector.length > 0) await repos.docMountChunks.clearVectorsIfUnchanged(withVector);
  await repos.embeddingStatus.deleteByEntityIds('MOUNT_CHUNK', chunks.map((chunk) => chunk.id), { keepEmbeddedSince: readAt });
  logger.debug('Dropped the vectors of closed chunks', { chunks: chunks.length, vectors: withVector.length });
}

/**
 * Settle the embedding status of a chunk whose job was declined and that is not
 * closed. A row that says it is embedded stays, for the vector does. One that says
 * it waits goes, since no job is left. So does a failure: the pass over chunks
 * that failed takes the oldest first, and one that is never tried would keep its
 * place there. With no row the chunk is asked for like a new one.
 */
export async function settleStatusOfDeclinedChunk(chunkId: string): Promise<void> {
  await getRepositories().embeddingStatus.deleteByEntityIds('MOUNT_CHUNK', [chunkId], { keepEmbeddedSince: '' });
}
