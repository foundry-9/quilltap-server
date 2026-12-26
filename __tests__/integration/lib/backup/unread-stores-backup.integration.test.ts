/**
 * A backup that could not read part of the document stores says so: in the
 * manifest, which the answer to the request carries, and again in the restore
 * preview, before anything is replaced; and a replace-mode restore refuses it
 * until the loss is accepted (#1001). A real instance; the read faults are
 * injected at the driver.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { previewRestore } from '@/lib/backup/restore/preview';
import { restore } from '@/lib/backup/restore/restore';
import { IncompleteBackupError } from '@/lib/backup/unread-parts';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { storeMountFile } from '@/lib/mount-index/store-file';
import type { BackupManifest, RestoreSummary } from '@/lib/backup/types';

let instance: RealInstance;

/** Every statement whose SQL matches `broken` fails as a damaged file does. */
async function withDamage<T>(broken: RegExp, run: () => Promise<T>): Promise<T> {
  const db = getRawMountIndexDatabase()!;
  const prepare = db.prepare.bind(db);
  const spy = jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    if (broken.test(sql)) throw Object.assign(new Error('database disk image is malformed'), { code: 'SQLITE_CORRUPT' });
    return prepare(sql);
  }) as never);
  try { return await run(); } finally { spy.mockRestore(); }
}

async function backUp(options?: { compact?: boolean }): Promise<{ manifest: BackupManifest; previewWarnings: string[]; previewUnread: RestoreSummary['unread'] }> {
  const { zipPath, manifest } = await createBackup(SINGLE_USER_ID, options);
  try {
    const preview = await previewRestore(zipPath);
    return { manifest, previewWarnings: preview.warnings, previewUnread: preview.unread };
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

beforeAll(async () => {
  instance = await startRealInstance('backup-unread-stores');
  const store = await getRepositories().docMountPoints.create({
    name: 'Field Notes', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle',
    conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  await writeDatabaseDocument(store.id, 'note.md', '# Note');
  await storeMountFile({ mountPointId: store.id, relativePath: 'a.bin', data: Buffer.from([1, 2, 0xff]), enqueueEmbedding: false });
  await storeMountFile({ mountPointId: store.id, relativePath: 'b.bin', data: Buffer.from([3, 4, 0xff]), enqueueEmbedding: false });
}, 240_000);

afterAll(async () => { await instance?.stop(); });

it('has nothing to say of a healthy instance', async () => {
  const { manifest, previewWarnings, previewUnread } = await backUp();
  expect(manifest.warnings).toBeUndefined();
  expect(manifest).not.toHaveProperty('unread');
  expect(previewUnread).toEqual([]);
  expect(previewWarnings).toEqual([]);
  expect(manifest.counts.docMountBlobs).toBe(2);
  expect(manifest.counts.docMountDocuments).toBeGreaterThan(0);
});

it('names each table it could not read', async () => {
  const { manifest, previewWarnings, previewUnread } = await withDamage(/FROM "doc_mount_(documents|blobs)"$/, () => backUp());
  expect(manifest.warnings).toEqual([
    expect.stringMatching(/could not be read: the text of the stored documents/),
    expect.stringMatching(/could not be read: the stored pictures, PDFs and other files/),
  ]);
  expect(previewWarnings).toEqual(manifest.warnings);
  expect(manifest.unread).toEqual([
    { kind: 'table', name: 'doc_mount_documents', contents: 'the text of the stored documents' },
    { kind: 'table', name: 'doc_mount_blobs', contents: 'the stored pictures, PDFs and other files' },
  ]);
  expect(previewUnread).toEqual(manifest.unread);
});

it('counts the stored files whose bytes could not be read, and not as carried', async () => {
  const { manifest } = await withDamage(/^SELECT data FROM "doc_mount_blobs"/, () => backUp());
  expect(manifest.warnings).toEqual([expect.stringMatching(/^2 stored pictures or other files could not be read/)]);
  expect(manifest.counts.docMountBlobs).toBe(0);
  expect(manifest.unread).toEqual([{ kind: 'stored-files', count: 2, contents: '2 stored pictures or other files' }]);
});

it('takes a table that was never made for an empty one', async () => {
  const db = getRawMountIndexDatabase()!;
  db.exec('ALTER TABLE doc_mount_link_aliases RENAME TO set_aside');
  try {
    expect((await backUp()).manifest.warnings).toBeUndefined();
  } finally {
    db.exec('ALTER TABLE set_aside RENAME TO doc_mount_link_aliases');
  }
});

it('says a file deleted while the backup was being made is not in it, and calls nothing unread', async () => {
  const db = getRawMountIndexDatabase()!;
  const prepare = db.prepare.bind(db);
  const spy = jest.spyOn(db, 'prepare').mockImplementation(((sql: string) =>
    /^SELECT data FROM "doc_mount_blobs"/.test(sql) ? { get: () => undefined } : prepare(sql)) as never);
  try {
    const { manifest } = await backUp();
    expect(manifest.warnings).toEqual([expect.stringMatching(/^2 stored files were deleted while/)]);
    expect(manifest).not.toHaveProperty('unread');
  } finally {
    spy.mockRestore();
  }
});

describe('search data that cannot be read (#1013)', () => {
  const CHUNKS = /FROM "doc_mount_chunks"$/;
  const zips: string[] = [];
  const damagedBackup = async (broken: RegExp, options?: { compact?: boolean }) => {
    const made = await withDamage(broken, () => createBackup(SINGLE_USER_ID, options));
    zips.push(made.zipPath);
    return made;
  };
  afterAll(() => zips.forEach((zip) => fs.rmSync(zip, { force: true })));

  it('is named by a full backup, which then does not replace unasked', async () => {
    const { zipPath, manifest } = await damagedBackup(CHUNKS);
    expect(manifest.unread).toEqual([
      { kind: 'table', name: 'doc_mount_chunks', contents: 'the search data of the document stores' },
    ]);
    await expect(restore(zipPath, { mode: 'replace' })).rejects.toThrow(IncompleteBackupError);
  }, 240_000);

  it('leaves a compact backup still answering for the tables it does carry', async () => {
    const { zipPath, manifest } = await damagedBackup(/FROM "doc_mount_(chunks|documents)"$/, { compact: true });
    expect(manifest.unread).toEqual([
      { kind: 'table', name: 'doc_mount_documents', contents: 'the text of the stored documents' },
    ]);
    await expect(restore(zipPath, { mode: 'replace' })).rejects.toThrow(IncompleteBackupError);
  }, 240_000);

  it('is nothing to a compact backup, which leaves it out anyway and replaces unasked', async () => {
    const { manifest: previewed, previewWarnings, previewUnread } = await withDamage(CHUNKS, () => backUp({ compact: true }));
    expect(previewed.compact).toBe(true);
    expect(previewWarnings).toEqual([]);
    expect(previewUnread).toEqual([]);

    const { zipPath, manifest } = await damagedBackup(CHUNKS, { compact: true });
    expect(manifest.warnings).toBeUndefined();
    expect(manifest).not.toHaveProperty('unread');
    const summary = await restore(zipPath, { mode: 'replace' });
    expect(summary.docMountDocuments).toBe(manifest.counts.docMountDocuments);
    expect(summary.docMountDocuments).toBeGreaterThan(0);
  }, 240_000);
});

describe('restoring a backup that is missing parts', () => {
  let zipPath: string;
  const held = () => {
    const db = getRawMountIndexDatabase()!;
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    return {
      documents: count('doc_mount_documents'),
      blobs: count('doc_mount_blobs'),
      links: count('doc_mount_file_links'),
      stores: count('doc_mount_points'),
    };
  };

  beforeAll(async () => {
    ({ zipPath } = await withDamage(/FROM "doc_mount_documents"$/, () => createBackup(SINGLE_USER_ID)));
  }, 240_000);
  afterAll(() => fs.rmSync(zipPath, { force: true }));

  it('refuses to replace, and deletes nothing', async () => {
    const before = held();
    expect(before.documents).toBeGreaterThan(0);
    await expect(restore(zipPath, { mode: 'replace' })).rejects.toThrow(IncompleteBackupError);
    expect(held()).toEqual(before);
  }, 240_000);

  it('imports it as new data without asking', async () => {
    const before = held();
    const summary = await restore(zipPath, { mode: 'new-account' });
    expect(summary.warnings).toContainEqual(expect.stringContaining('The backup noted: Not in this backup'));
    expect(held().stores).toBeGreaterThan(before.stores);
  }, 240_000);

  it('replaces once the loss is accepted', async () => {
    const summary = await restore(zipPath, { mode: 'replace', acceptMissingData: true });
    expect(summary.docMountPoints).toBeGreaterThan(0);
    expect(summary.docMountDocuments).toBe(0);
  }, 240_000);
});
