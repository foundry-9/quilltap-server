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
// The real client; one test has it answer once that the mount index cannot be read.
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => {
  const actual = jest.requireActual('@/lib/database/backends/sqlite/mount-index-client');
  return { ...actual, isMountIndexDegraded: jest.fn(actual.isMountIndexDegraded) };
});
// Which backups count as made before the text files were read once is the tests' to say:
// the backup they make is always of this build, whatever its number.
jest.mock('@/lib/backup/restore/other-text-pass', () => ({
  ...jest.requireActual('@/lib/backup/restore/other-text-pass'),
  backupPredatesOtherTextPass: jest.fn(() => true),
}));
// The real pass, which one test makes fail.
jest.mock('@/migrations/lib/held-markdown-policy', () => {
  const actual = jest.requireActual('@/migrations/lib/held-markdown-policy');
  return {
    ...actual,
    closeHeldMarkdownByFrontmatter: jest.fn(actual.closeHeldMarkdownByFrontmatter),
    closeHeldTextByFrontmatter: jest.fn(actual.closeHeldTextByFrontmatter),
  };
});

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import type { RestoreOptions } from '@/lib/backup/types';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { isMigrationRecordedIn } from '@/migrations/lib/ledger-read';
import { closeHeldMarkdownByFrontmatter, closeHeldTextByFrontmatter } from '@/migrations/lib/held-markdown-policy';
import { backupPredatesOtherTextPass } from '@/lib/backup/restore/other-text-pass';
import packageJson from '../../../../package.json';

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
const closedByText = (warnings: string[]) => warnings.filter((warning) => /were closed to characters; the backup held them open/.test(warning));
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
  // A text file that is not Markdown and says the same: closed only by its flags, which a backup made before 5.0.6 can hold open.
  await storeMountFile({
    mountPointId: store, relativePath: 'Letters/sealed.txt', data: Buffer.from('---\ncharacter_read: false\n---\nThe lamps are out.'),
    originalMimeType: 'text/plain', enqueueEmbedding: false,
  });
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
    'Letters/sealed.txt': { ...CLOSED, updatedAt: CHANGED },
  };
  jest.mocked(closeHeldTextByFrontmatter).mockClear();
  jest.mocked(backupPredatesOtherTextPass).mockClear().mockReturnValue(true);
  const replaced = await restoreIt('replace');
  expect(accessWarnings(replaced.warnings)).toEqual([]);
  expect(rowsOf(store)).toEqual(expected);
  // The backup is asked about by the version in its own manifest.
  expect(backupPredatesOtherTextPass).toHaveBeenCalledWith(packageJson.version);
  expect(closeHeldTextByFrontmatter).toHaveBeenCalledTimes(1);
  expect(closedByText(replaced.warnings)).toEqual([expect.stringMatching(/^1 text file/)]);

  // Beside what is here: the files that were here before are not the restore's to read.
  db().prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 1, allowCharacterWrite = 1, allowEmbed = 1 WHERE mountPointId = ? AND relativePath = ?')
    .run(store, 'Letters/sealed.txt');
  const added = await restoreIt('new-account');
  const copy = (await getRepositories().docMountPoints.findAll()).find((one) => one.id !== store && one.name.startsWith('Harbour Papers'))!;
  expect(rowsOf(copy.id)).toEqual(expected);
  expect(rowsOf(store)['Letters/sealed.txt']).toMatchObject(OPEN);
  expect(closedByText(added.warnings)).toEqual([expect.stringMatching(/^1 text file/)]);
}, 240_000);

it('a restore of a backup made since the text files were read leaves them as the backup held them', async () => {
  jest.mocked(closeHeldTextByFrontmatter).mockClear();
  jest.mocked(backupPredatesOtherTextPass).mockReturnValue(false);
  const replaced = await restoreIt('replace');
  expect(closeHeldTextByFrontmatter).not.toHaveBeenCalled();
  expect(closedByText(replaced.warnings)).toEqual([]);
  const rows = rowsOf(store);
  expect(rows['Letters/sealed.txt']).toMatchObject(OPEN);
  // The Markdown files are read whatever made the backup.
  expect(rows['Letters/keeper.md']).toMatchObject(CLOSED);
}, 240_000);

it('a text pass that fails is a warning, and the restore goes on', async () => {
  jest.mocked(backupPredatesOtherTextPass).mockReturnValue(true);
  jest.mocked(closeHeldTextByFrontmatter).mockImplementationOnce(async () => { throw new Error('the disk is full'); });
  const { warnings } = await restoreIt('replace');
  expect(warnings.filter((warning) => /restored text files/.test(warning))).toHaveLength(1);
  expect(rowsOf(store)['Letters/sealed.txt']).toMatchObject(OPEN);
}, 240_000);

it('a pass that fails is a warning, and the restore goes on', async () => {
  jest.mocked(closeHeldMarkdownByFrontmatter).mockImplementationOnce(() => { throw new Error('the disk is full'); });
  const { warnings } = await restoreIt('replace');
  expect(accessWarnings(warnings)).toHaveLength(1);
  expect(rowsOf(store)['open.md']).toMatchObject(OPEN);
}, 240_000);

it('beside what is here, a restore that cannot list what was here reads no text file, and says so', async () => {
  jest.mocked(backupPredatesOtherTextPass).mockReturnValue(true);
  jest.mocked(closeHeldTextByFrontmatter).mockClear();
  // As the store's own text file was before: open, though it says otherwise, by the rule of today.
  db().prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 1, allowCharacterWrite = 1, allowEmbed = 1 WHERE mountPointId = ? AND relativePath = ?')
    .run(store, 'Letters/sealed.txt');
  // The first thing a restore asks the mount index for is what it holds now.
  jest.mocked(isMountIndexDegraded).mockReturnValueOnce(true);
  const { warnings } = await restoreIt('new-account');
  expect(closeHeldTextByFrontmatter).not.toHaveBeenCalled();
  expect(warnings.filter((warning) => /restored text files could not be checked/.test(warning))).toHaveLength(1);
  expect(rowsOf(store)['Letters/sealed.txt']).toMatchObject(OPEN);
}, 240_000);
