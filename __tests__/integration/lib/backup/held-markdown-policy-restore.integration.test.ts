/**
 * A backup made before 5.0.4 can hold an uploaded Markdown file whose own
 * frontmatter says `character_read: false` with a row that calls it open. The
 * migration that closed such rows has run here already and does not run again,
 * so the restore closes them itself.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/character-vault-bridge');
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
// The real pass, which one test makes fail.
jest.mock('@/migrations/lib/held-markdown-policy', () => {
  const actual = jest.requireActual('@/migrations/lib/held-markdown-policy');
  return { ...actual, closeHeldMarkdownByFrontmatter: jest.fn(actual.closeHeldMarkdownByFrontmatter) };
});

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import type { RestoreOptions } from '@/lib/backup/types';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';
import { closeHeldMarkdownByFrontmatter } from '@/migrations/lib/held-markdown-policy';

const CHANGED = '2025-01-02T03:04:05.000Z';
const OPEN = { allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 };
const CLOSED = { allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 };

let instance: RealInstance;
let store: string;
let zipPath: string;
const db = () => getRawMountIndexDatabase()!;
const rowsOf = (mountPointId: string) => Object.fromEntries((db().prepare(
  'SELECT relativePath, allowCharacterRead, allowCharacterWrite, allowEmbed, updatedAt FROM doc_mount_file_links WHERE mountPointId = ?',
).all(mountPointId) as Array<{ relativePath: string }>).map(({ relativePath, ...row }) => [relativePath, row]));
const accessWarnings = (warnings: string[]) => warnings.filter((warning) => /what characters may do/.test(warning));
const restoreIt = (mode: RestoreOptions['mode']) => restore(zipPath, { mode });

beforeAll(async () => {
  instance = await startRealInstance('held-markdown-policy-restore');
  store = (await getRepositories().docMountPoints.create({
    name: 'Harbour Papers', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  for (const [relativePath, flags] of [['Letters/keeper.md', 'character_read: false'], ['Letters/hours.md', 'character_write: false'], ['open.md', 'mood: calm']]) {
    await storeMountFile({
      mountPointId: store, relativePath, data: Buffer.from(`---\n${flags}\n---\nThe lamps are lit.`), originalMimeType: 'text/markdown',
      treatNativeTextAsDocument: false, enqueueEmbedding: false,
    });
  }
  // A hard link with another ending, and a content row that still says its file came from disk.
  const { docMountFileLinks } = getRepositories();
  const keeper = (await docMountFileLinks.findByMountPointAndPath(store, 'Letters/keeper.md'))!;
  const linked = (await docMountFileLinks.addLinkAt(keeper.id, { mountPointId: store, relativePath: 'keeper.txt', fileName: 'keeper.txt', folderId: null }))!;
  await docMountFileLinks.bindLinkGroup(keeper.id, linked);
  const hours = (await docMountFileLinks.findByMountPointAndPath(store, 'Letters/hours.md'))!;
  db().prepare("UPDATE doc_mount_files SET source = 'filesystem' WHERE id = ?").run(hours.fileId);
  // As an earlier version left the rows.
  db().prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 1, allowCharacterWrite = 1, allowEmbed = 1, updatedAt = ? WHERE mountPointId = ?').run(CHANGED, store);
  ({ zipPath } = await createBackup(SINGLE_USER_ID));
}, 240_000);
afterAll(async () => {
  fs.rmSync(zipPath, { force: true });
  await instance?.stop();
});

it('a restore closes what the files themselves close, in both modes, and leaves their dates', async () => {
  expect(isMigrationRecordedIn(getRawDatabase()!, 'close-held-markdown-by-frontmatter-v1')).toBe(true);
  const expected = {
    'Letters/keeper.md': { ...CLOSED, updatedAt: CHANGED },
    'keeper.txt': { ...CLOSED, updatedAt: CHANGED },
    'Letters/hours.md': { ...OPEN, allowCharacterWrite: 0, updatedAt: CHANGED },
    'open.md': { ...OPEN, updatedAt: CHANGED },
  };
  const replaced = await restoreIt('replace');
  expect(accessWarnings(replaced.warnings)).toEqual([]);
  expect(rowsOf(store)).toEqual(expected);

  await restoreIt('new-account');
  const copy = (await getRepositories().docMountPoints.findAll()).find((one) => one.id !== store && one.name.startsWith('Harbour Papers'))!;
  expect(rowsOf(copy.id)).toEqual(expected);
}, 240_000);

it('a pass that fails is a warning, and the restore goes on', async () => {
  jest.mocked(closeHeldMarkdownByFrontmatter).mockImplementationOnce(() => { throw new Error('the disk is full'); });
  const { warnings } = await restoreIt('replace');
  expect(accessWarnings(warnings)).toHaveLength(1);
  expect(rowsOf(store)['open.md']).toMatchObject(OPEN);
}, 240_000);
