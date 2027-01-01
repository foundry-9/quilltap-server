/**
 * Which writes of a job's batch may not be made, because the store they change
 * takes none (#1507).
 *
 * A job's tool asks the writers' guard before it answers, against the store as it
 * is then. The parent makes the write later, when the store may have been switched
 * off, or a conversion begun. The repositories below the store doors do not ask,
 * so the replay asks here for each write, inside the transaction that makes it.
 *
 * The character whose vault it is may have been archived meanwhile. Such a vault takes
 * nothing new, and a write that only takes something out of it is made (S10.P8).
 *
 * @module background-jobs/host/shut-stores
 */

import { readEach } from '@/lib/database/repositories/read-each';
import { getRepositories } from '@/lib/repositories/factory';
import { storeOwnerOf, storeRefusalNow } from '@/lib/mount-index/archived-owner';
import { storeWriteRefusal } from '@/lib/mount-index/capabilities';
import { isNeededToWake, leavingRefusal } from '@/lib/mount-index/needed-to-wake';
import { logger } from '@/lib/logger';
import type { ChildWritePayload } from '../ipc-types';
import { UndoneWork } from './undone-work';
import { DOC_MOUNT_FOLDER_CREATE } from './write-partition';

const log = logger.child({ module: 'jobs:host:shut-stores' });

/** What a write names its store by: the store itself, a link, a folder, or a chunk; whether it only takes something out of it; and whether the file itself leaves. */
type Named = { store?: unknown; link?: unknown; folder?: unknown; chunk?: unknown; takesOut?: true; leaves?: 'delete' | 'moveOut' };

const addressed = (arg: unknown): Named => ({ store: (arg as { mountPointId?: unknown } | undefined)?.mountPointId });
const byLink = ([linkId]: readonly unknown[]): Named[] => [{ link: linkId }];
const byFolder = ([folderId]: readonly unknown[]): Named[] => [{ folder: folderId }];
const byChunk = ([chunkId]: readonly unknown[]): Named[] => [{ chunk: chunkId }];
const byBlob = ([, , linkId]: readonly unknown[]): Named[] => [{ link: linkId }];
const byStore = ([mountPointId]: readonly unknown[]): Named[] => [{ store: mountPointId }];

type NamesStores = (args: readonly unknown[]) => Named[];
/**
 * A write that only removes. Not one of a chunk: chunks are dropped where a text is
 * written over, and a file whose new text was left out keeps those it has.
 */
const takesOut = (names: NamesStores): NamesStores => (args) => names(args).map((named) => ({ ...named, takesOut: true }));

const fileGoes = ([linkId]: readonly unknown[]): Named[] => [{ link: linkId, takesOut: true, leaves: 'delete' }];

/**
 * The writes that change what a store holds: its files, folders and chunks, and
 * what is filed beside a file (caption, provenance, tags, subjects). Every other
 * write the repositories of a store's content offer to a job is in
 * {@link NOT_ASKED}, with why; `shut-stores.test.ts` fails for one in neither.
 */
export const CHANGES: Readonly<Record<string, NamesStores>> = {
  'docMountFileLinks.create': ([input]) => [addressed(input)],
  'docMountFileLinks.linkDocumentContent': ([input]) => [addressed(input)],
  'docMountFileLinks.linkBlobContent': ([input]) => [addressed(input)],
  'docMountFileLinks.moveLink': ([linkId, to]) => [{ link: linkId, takesOut: true, leaves: 'moveOut' }, addressed(to)],
  'docMountFileLinks.addLinkAt': ([, to]) => [addressed(to)],
  'docMountFileLinks.deleteWithGC': fileGoes,
  'docMountFileLinks.delete': fileGoes,
  'docMountFileLinks.update': byLink,
  'docMountFileLinks.updateDescription': byLink,
  'docMountFileLinks.updateReplacedFile': byLink,
  'docMountFileLinks.setLinkTimestamps': byLink,
  'docMountFileLinks.clearLinkGroup': byLink,
  'docMountFileLinks.removeSubjects': takesOut(byLink),
  'docMountFileLinks.removeFiledUnder': ([, , mountPointId]) => [{ store: mountPointId, takesOut: true }],
  'docMountLinkMeta.upsertLinkMeta': byLink,
  'docMountLinkMeta.addLinkMeta': byLink,
  'docMountLinkMeta.addSubject': byLink,
  'docMountLinkMeta.addSubjects': byLink,
  'docMountLinkMeta.addTag': byLink,
  'docMountLinkMeta.removeTag': takesOut(byLink),
  'docMountLinkMeta.setRefiledFromFolder': byLink,
  'docMountBlobs.create': ([input]) => [addressed(input)],
  'docMountBlobs.updateDescription': byBlob,
  'docMountBlobs.updateExtractedText': byBlob,
  'docMountChunks.create': ([input]) => [addressed(input)],
  'docMountChunks.bulkInsert': ([inputs]) => (Array.isArray(inputs) ? inputs.map(addressed) : []),
  'docMountChunks.update': byChunk,
  'docMountChunks.delete': byChunk,
  'docMountChunks.deleteByLinkId': byLink,
  'docMountChunks.replaceForLink': byLink,
  'docMountFolders.create': ([input]) => [addressed(input)],
  'docMountFolders.update': byFolder,
  'docMountFolders.delete': takesOut(byFolder),
  'docMountFolders.deleteByMountPointId': takesOut(byStore),
};

const VECTORS = 'the vector of a chunk: `askToEmbed` decides about those';
const BESIDE_THE_STORES = 'only a restore or an import writes this row by itself, in the parent; a job writes it through a link';

/** The writes that are made without the question, and why. */
export const NOT_ASKED: Readonly<Record<string, string>> = {
  'docMountFileLinks.updatePolicyFlags': 'follows a file that has already changed on disk; left out, it could leave open a file that its owner has closed',
  'docMountFileLinks.settleChunkCounts': 'a count beside the rows, put right over the whole index',
  'docMountChunks.updateEmbedding': VECTORS,
  'docMountChunks.clearEmbeddingsByLinkId': VECTORS,
  'docMountChunks.clearVectorsIfUnchanged': VECTORS,
  'docMountLinkMeta.addRows': BESIDE_THE_STORES,
  'docMountLinkAliases.addAliases': 'the old id of a file that stands where it stood',
  'docMountDocuments.create': BESIDE_THE_STORES,
  'docMountDocuments.update': BESIDE_THE_STORES,
  'docMountDocuments.delete': BESIDE_THE_STORES,
  'docMountFiles.create': BESIDE_THE_STORES,
  'docMountFiles.update': BESIDE_THE_STORES,
  'docMountFiles.delete': BESIDE_THE_STORES,
};

/** A store that takes no write now, and the guard's reason. */
export interface ShutStore {
  mountPointId: string;
  why: string;
}

/** Why a store refuses what is put in, and what is taken out; null where it does not. */
interface Refusals {
  puttingIn: string | null;
  takingOut: string | null;
  /** Of one file that is to leave ({@link leavingRefusal}). */
  leaving: (verb: 'delete' | 'moveOut', relativePath: string) => Promise<string | null>;
}

const idOnly = (mountPointId: string | undefined) => (mountPointId ? { mountPointId } : null);

/** Asks of each write of one batch; a store's row, and its owner's, is read once for the batch's transaction. */
export function shutStoresOfBatch(): (write: ChildWritePayload) => Promise<ShutStore | null> {
  const refusals = new Map<string, Refusals>();
  const refusalsOf = async (mountPointId: string): Promise<Refusals> => {
    let known = refusals.get(mountPointId);
    if (!known) {
      const store = await getRepositories().docMountPoints.findById(mountPointId);
      known = store
        ? {
          puttingIn: await storeRefusalNow(store, 'write'),
          takingOut: storeWriteRefusal(store, 'delete'),
          leaving: async (verb, relativePath) => (isNeededToWake(relativePath) ? leavingRefusal(store, verb, relativePath, await storeOwnerOf(store)) : null),
        }
        : { puttingIn: null, takingOut: null, leaving: async () => null };
      refusals.set(mountPointId, known);
    }
    return known;
  };
  const placeOf = async ({ store, link, folder, chunk }: Named): Promise<{ mountPointId: string; relativePath?: string } | null> => {
    const { docMountFileLinks, docMountFolders, docMountChunks } = getRepositories();
    if (typeof link === 'string') return docMountFileLinks.findByIdWithContent(link);
    if (typeof folder === 'string') return idOnly((await docMountFolders.findById(folder))?.mountPointId);
    if (typeof chunk === 'string') return idOnly((await docMountChunks.findById(chunk))?.mountPointId);
    return idOnly(typeof store === 'string' ? store : undefined);
  };
  return async ({ method, args }) => {
    if (!Object.hasOwn(CHANGES, method)) return null;
    for (const named of CHANGES[method](args)) {
      const place = await placeOf(named);
      if (!place?.mountPointId) continue;
      const { mountPointId, relativePath } = place;
      const { puttingIn, takingOut, leaving } = await refusalsOf(mountPointId);
      const why = named.takesOut
        ? takingOut ?? (named.leaves && relativePath ? await leaving(named.leaves, relativePath) : null)
        : puttingIn;
      if (why) return { mountPointId, why };
    }
    return null;
  };
}

/** The changes of a batch that are not made. */
export interface LeftOutChanges {
  /** Asks of one write; the one asker of the batch, so that the verdict and a later question agree. */
  shutStoreOf: ReturnType<typeof shutStoresOfBatch>;
  /** By the mark their writes carry: the store that takes no write now. */
  changes: ReadonlyMap<string, ShutStore>;
  /** Whether a write is not made because another part of its change cannot be. */
  has(write: ChildWritePayload): boolean;
  /** Told of every write of the batch that is not made, and answers for them at its end. */
  undone: UndoneWork;
}

/**
 * What of a change is made all the same: a folder, since a later write outside the
 * change may name it by its id and would fail without it, and a queued job, since
 * the rest of the turn may have counted on that one and queued none of its own.
 */
const MADE_ALL_THE_SAME = (method: string): boolean => method === DOC_MOUNT_FOLDER_CREATE || method.startsWith('backgroundJobs.');

/**
 * The changes of several writes (`asOneChange`) that cannot be made whole, because
 * the store of one of the writes takes none now. None of their writes is made, in
 * the main database either, so this is asked before the first write of the batch.
 * It sees the stores that the writes themselves name, not one that a hard link
 * reaches nor that of a character's or a project's own record.
 *
 * A store whose row is not there, or could not be read and was answered with null,
 * counts as one that takes writes, as it does for each write by itself.
 */
export async function changesLeftOut(
  writes: readonly ChildWritePayload[],
  shutStoreOf: LeftOutChanges['shutStoreOf'],
  jobId: string,
): Promise<LeftOutChanges> {
  const changes = new Map<string, ShutStore>();
  for (const write of writes) {
    if (!write.oneChange || changes.has(write.oneChange)) continue;
    const shut = await shutStoreOf(write);
    if (shut) changes.set(write.oneChange, shut);
  }
  const has = (write: ChildWritePayload): boolean =>
    write.oneChange !== undefined && changes.has(write.oneChange) && !MADE_ALL_THE_SAME(write.method);
  for (const [oneChange, { mountPointId }] of changes) {
    log.warn('A change of several writes was left out whole: the store of one of them takes no write now', {
      jobId, oneChange, mountPointId, leftOut: writes.filter((write) => write.oneChange === oneChange && has(write)).length,
    });
  }
  return { shutStoreOf, changes, has, undone: new UndoneWork() };
}

/** Those of the stores that take no write now, one that cannot be read among them. */
export async function shutStoresAmong(mountPointIds: Iterable<string>): Promise<Set<string>> {
  const { rows, unread } = await readEach(mountPointIds, async id => {
    const store = await getRepositories().docMountPoints.findById(id);
    return store && { id, shut: (await storeRefusalNow(store, 'write')) !== null };
  });
  return new Set([...unread.map(({ key }) => key), ...[...rows.values()].filter(({ shut }) => shut).map(({ id }) => id)]);
}
