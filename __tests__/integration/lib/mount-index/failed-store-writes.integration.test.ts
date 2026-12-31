/**
 * A write to a document store that the database refused throws, and nothing
 * reports it as done (refactor 5.1, S1.P12, L013). Before, a failed delete
 * answered as a link that was not there; the store then announced the file as
 * deleted, and the document tools said that it was.
 *
 * The mount index is locked by another connection, so the reads before each
 * write work.
 */

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { whileLocked } from '../../../helpers/locked-database';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRepositories } from '@/lib/repositories/factory';
import { copyDatabaseFile, deleteDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { onDocumentDeleted } from '@/lib/mount-index/db-store-events';
import { linkFile } from '@/lib/mount-index/file-ops';
import { extractBlobText, storeMountFile } from '@/lib/mount-index/store-file';
import { deleteWardrobeItemImageLink } from '@/lib/file-storage/wardrobe-image-bridge';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

let instance: RealInstance;
let store: string;
let deleted: string[];
let stopListening: () => void;

const links = () => getRepositories().docMountFileLinks;
const chunks = () => getRepositories().docMountChunks;
const blobs = () => getRepositories().docMountBlobs;
const linkAt = async (relativePath: string) => (await links().findByMountPointAndPath(store, relativePath))!;
const db = () => getRawMountIndexDatabase()!;

beforeAll(async () => { instance = await startRealInstance('failed-store-writes', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

const makeStore = async (mountType: 'database' | 'filesystem', basePath = '') => (await getRepositories().docMountPoints.create({
  name: `Ledgers ${randomUUID()}`, mountType, basePath, enabled: true, includePatterns: [], excludePatterns: [],
} as never)).id;

beforeEach(async () => {
  store = await makeStore('database');
  // Bytes of its own: files with the same bytes share one content row.
  await writeDatabaseDocument(store, 'ledger.md', `# Ledger\n\nTwo crates of figs for ${store}.`);
  deleted = [];
  stopListening = onDocumentDeleted(({ relativePath }) => { deleted.push(relativePath); });
});
afterEach(() => {
  stopListening();
  jest.restoreAllMocks();
});

async function upload(relativePath: string) {
  await storeMountFile({
    mountPointId: store, relativePath, data: Buffer.from(`the bytes of ${relativePath} in ${store}`),
    originalMimeType: 'application/pdf', transcodeImages: false, extractText: false,
  });
  return (await blobs().findByMountPointAndPath(store, relativePath))!;
}

const BUSY = { code: 'SQLITE_BUSY' };

describe('a delete that fails', () => {
  it('is an error from the store, which announces nothing', async () => {
    await expect(whileLocked('mountIndex', () => deleteDatabaseDocument(store, 'ledger.md'))).rejects.toMatchObject(BUSY);

    expect(deleted).toEqual([]);
    expect(await linkAt('ledger.md')).not.toBeNull();
  });

  it('is told to the character that asked for it', async () => {
    const answer = await whileLocked('mountIndex', () => executeDocEditTool(
      'doc_delete_file' as never,
      { scope: 'document_store', mount_point: store, path: 'ledger.md' } as never,
      { userId: 'user-1', operatorOverride: true } as never,
    )) as { success: boolean };

    expect(answer.success).toBe(false);
    expect(deleted).toEqual([]);
  });

  it('of an item\'s picture is an error, and announces nothing', async () => {
    const item = randomUUID();
    await upload(`Wardrobe/images/${item}/coat.pdf`);

    await expect(whileLocked('mountIndex', () => deleteWardrobeItemImageLink(store, item, 'coat.pdf'))).rejects.toMatchObject(BUSY);
    expect(deleted).toEqual([]);

    await expect(deleteWardrobeItemImageLink(store, item, 'coat.pdf')).resolves.toBe(true);
    expect(deleted).toEqual([`Wardrobe/images/${item}/coat.pdf`]);
  });
});

describe('a delete of a file that went after it was looked up', () => {
  it('answers that it was not there, and announces nothing', async () => {
    const link = await linkAt('ledger.md');
    await links().deleteWithGC(link.id);
    jest.spyOn(links(), 'findByMountPointAndPath').mockResolvedValue(link);

    await expect(deleteDatabaseDocument(store, 'ledger.md')).resolves.toBe(false);
    expect(deleted).toEqual([]);
  });

  it('answers that it was made when the delete is only buffered, as in a job', async () => {
    jest.spyOn(links(), 'deleteWithGC').mockResolvedValue(undefined as never);

    await expect(deleteDatabaseDocument(store, 'ledger.md')).resolves.toBe(true);
  });
});

/** Each writer that used to answer for its own failure, with something for it to write. */
const WRITERS: Array<[string, () => Promise<() => Promise<unknown>>]> = [
  ['deleteWithGC', async () => { const { id } = await linkAt('ledger.md'); return () => links().deleteWithGC(id); }],
  ['delete, the base name', async () => { const { id } = await linkAt('ledger.md'); return () => links().delete(id); }],
  ['bindLinkGroup', async () => {
    const from = await linkAt('ledger.md');
    const copy = await copyDatabaseFile({ mountPointId: store, relativePath: 'ledger.md' }, { mountPointId: store, relativePath: 'copy.md' }, { bindGroup: false });
    return () => links().bindLinkGroup(from.id, copy);
  }],
  ['clearLinkGroup', async () => {
    const copy = await copyDatabaseFile({ mountPointId: store, relativePath: 'ledger.md' }, { mountPointId: store, relativePath: 'copy.md' }, { bindGroup: true });
    return () => links().clearLinkGroup(copy);
  }],
  ['setLinkTimestamps', async () => { const { id } = await linkAt('ledger.md'); return () => links().setLinkTimestamps(id, { lastModified: '2026-01-01T00:00:00.000Z' }); }],
  ['updateDescription', async () => { const { id, linkId } = await upload('invoice.pdf'); return () => blobs().updateDescription(id, 'An invoice', linkId); }],
  ['updateExtractedText', async () => {
    const { id, linkId } = await upload('invoice.pdf');
    return () => blobs().updateExtractedText(id, { extractedText: 'Figs', extractedTextSha256: null, extractionStatus: 'converted' }, linkId);
  }],
  ['a chunk\'s delete', async () => { const [chunk] = await chunks().findByLinkId((await linkAt('ledger.md')).id); return () => chunks().delete(chunk.id); }],
  ['clearEmbeddingsByLinkId', async () => {
    const { id } = await linkAt('ledger.md');
    db().prepare('UPDATE doc_mount_chunks SET embedding = zeroblob(8) WHERE linkId = ?').run(id);
    return () => chunks().clearEmbeddingsByLinkId(id);
  }],
  ['sweepOrphanedFiles', async () => {
    const { id } = await linkAt('ledger.md');
    db().prepare('DELETE FROM doc_mount_chunks WHERE linkId = ?').run(id);
    db().prepare('DELETE FROM doc_mount_file_links WHERE id = ?').run(id);
    return () => links().sweepOrphanedFiles();
  }],
  ['sweepOrphanedStoreChildren', async () => {
    db().pragma('foreign_keys = OFF');
    db().prepare('DELETE FROM doc_mount_points WHERE id = ?').run(store);
    db().pragma('foreign_keys = ON');
    return () => links().sweepOrphanedStoreChildren();
  }],
];

it.each(WRITERS)('%s throws when it fails, and works afterwards', async (_name, prepare) => {
  const write = await prepare();

  await expect(whileLocked('mountIndex', write)).rejects.toMatchObject(BUSY);

  const answer = await write();
  expect(answer).toBeTruthy();
});

describe('a caption and an extracted text', () => {
  it.each(['doc_mount_blobs', 'doc_mount_file_links'])('are an error, not "no such file", when %s cannot be read', async (table) => {
    const { id, linkId } = await upload('invoice.pdf');
    const mend = instance.breakTable(table);
    try {
      // The read before the caption's write is what fails here.
      await expect(blobs().updateDescription(id, 'An invoice', linkId)).rejects.toMatchObject({ code: 'READ_FAILED' });
      await expect(blobs().updateExtractedText(id, { extractedText: 'Figs', extractedTextSha256: null, extractionStatus: 'converted' }, linkId))
        .rejects.toMatchObject({ code: expect.stringMatching(/^SQLITE_CORRUPT/) });
    } finally {
      mend();
    }
  });

  it('are not written, and say so, when the link holds another file by now', async () => {
    const { id } = await upload('invoice.pdf');
    const other = await upload('receipt.pdf');
    await expect(blobs().updateDescription(id, 'An invoice', other.linkId)).resolves.toBeNull();
    await expect(blobs().updateExtractedText(id, { extractedText: 'Figs', extractedTextSha256: null, extractionStatus: 'converted' }, other.linkId))
      .resolves.toBe(false);
    expect((await linkAt('receipt.pdf')).description ?? '').toBe('');
  });

  it('that could not be recorded does not fail the upload it was read from', async () => {
    const { id, linkId } = await upload('invoice.pdf');
    await expect(whileLocked('mountIndex', () => extractBlobText({
      blobId: id, linkId, relativePath: 'invoice.pdf', data: Buffer.from('no pdf'), mountPointId: store,
    }))).resolves.toBe(false);
  });
});

describe('a hard link whose group could not be recorded', () => {
  it('is an error in the database, and leaves no copy behind to be in the way of the next try', async () => {
    const link = () => linkFile({ sourceMountPointId: store, sourcePath: 'ledger.md', destMountPointId: store, destPath: 'twin.md' });

    await expect(whileLocked('mountIndex', link)).rejects.toMatchObject(BUSY);
    expect(await linkAt('twin.md')).toBeNull();

    await link();
    expect((await linkAt('twin.md')).linkGroupId).toEqual((await linkAt('ledger.md')).linkGroupId);
  });

  it('is an error on disk too, where the new name is taken back (S8.P10)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'failed-store-writes-'));
    try {
      const folder = await makeStore('filesystem', root);
      await fs.writeFile(path.join(root, 'ledger.md'), '# Ledger');
      const link = () => linkFile({ sourceMountPointId: folder, sourcePath: 'ledger.md', destMountPointId: folder, destPath: 'twin.md' });

      await expect(whileLocked('mountIndex', link)).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
      expect(await fs.readdir(root)).toEqual(['ledger.md']);

      await expect(link()).resolves.toMatchObject({ strategy: 'fs-link' });
      expect((await fs.stat(path.join(root, 'twin.md'))).nlink).toBe(2);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('a hard link on disk of a file whose text cannot be read', () => {
  it.each(['chart.pdf', 'letter.docx'])('is made, with no group: %s', async (name) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'failed-store-writes-'));
    try {
      const folder = await makeStore('filesystem', root);
      await fs.writeFile(path.join(root, name), 'not what its name says');

      await expect(linkFile({ sourceMountPointId: folder, sourcePath: name, destMountPointId: folder, destPath: `twin-${name}` }))
        .resolves.toMatchObject({ strategy: 'fs-link' });

      expect((await fs.stat(path.join(root, `twin-${name}`))).nlink).toBe(2);
      for (const at of [name, `twin-${name}`]) {
        expect((await links().findByMountPointAndPath(folder, at))?.linkGroupId ?? null).toBeNull();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
