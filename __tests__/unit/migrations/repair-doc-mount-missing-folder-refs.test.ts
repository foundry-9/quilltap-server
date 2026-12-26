/**
 * repair-doc-mount-missing-folder-refs-v1 (#1110): a link or a folder whose
 * folder row is gone is filed again by its own path.
 *
 * Guards: migrations/scripts/repair-doc-mount-missing-folder-refs-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));

import {
  hasMissingFolderRefs,
  repairMissingFolderRefs,
} from '../../../migrations/scripts/repair-doc-mount-missing-folder-refs-v1';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const NOW = '2026-02-01T00:00:00.000Z';
let db: any;

const folder = (id: string, parentId: string | null, folderPath: string) =>
  db.prepare('INSERT INTO doc_mount_folders VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'mount-1', parentId, path.posix.basename(folderPath), folderPath, NOW, NOW);
const link = (id: string, relativePath: string, folderId: string | null) =>
  db.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?)').run(id, 'mount-1', relativePath, folderId, NOW);
const folderOf = (id: string) => db.prepare('SELECT folderId FROM doc_mount_file_links WHERE id = ?').get(id).folderId;
const folders = () => db.prepare('SELECT id, parentId, path FROM doc_mount_folders ORDER BY path').all();

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE doc_mount_folders (
      id TEXT PRIMARY KEY, mountPointId TEXT NOT NULL, parentId TEXT, name TEXT NOT NULL, path TEXT NOT NULL,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX folders_nocase ON doc_mount_folders (mountPointId, COALESCE(parentId, ''), name COLLATE NOCASE);
    CREATE TABLE doc_mount_file_links (
      id TEXT PRIMARY KEY, mountPointId TEXT NOT NULL, relativePath TEXT NOT NULL, folderId TEXT, updatedAt TEXT NOT NULL
    );
  `);
});
afterEach(() => db.close());

it('files a link under the folder made again at its path, or makes the folder', () => {
  folder('archive-2', null, 'Archive');
  link('harbor', 'archive/harbor.md', 'archive-1');
  link('pier', 'Letters/pier.md', 'letters-1');
  link('root', 'root.md', 'gone');
  expect(hasMissingFolderRefs(db)).toBe(true);

  expect(repairMissingFolderRefs(db)).toEqual({ folders: 0, links: 3, skipped: 0 });

  expect(folderOf('harbor')).toBe('archive-2');
  expect(folders().find((f: any) => f.id === folderOf('pier'))).toMatchObject({ path: 'Letters', parentId: null });
  expect(folderOf('root')).toBeNull();
  expect(hasMissingFolderRefs(db)).toBe(false);
});

it('gives a folder whose parent is gone its parent back', () => {
  folder('old', 'archive-1', 'Archive/old');
  link('harbor', 'Archive/old/harbor.md', 'old');
  expect(hasMissingFolderRefs(db)).toBe(true);

  expect(repairMissingFolderRefs(db)).toEqual({ folders: 1, links: 0, skipped: 0 });

  const [archive, old] = folders();
  expect(archive).toMatchObject({ path: 'Archive', parentId: null });
  expect(old).toEqual({ id: 'old', path: 'Archive/old', parentId: archive.id });
  expect(folderOf('harbor')).toBe('old');
});

it('leaves a store with nothing missing alone', () => {
  folder('notes', null, 'Notes');
  link('harbor', 'Notes/harbor.md', 'notes');
  link('root', 'root.md', null);
  expect(hasMissingFolderRefs(db)).toBe(false);
  expect(repairMissingFolderRefs(db)).toEqual({ folders: 0, links: 0, skipped: 0 });
});

it('has nothing to do before the tables exist', () => {
  db.exec('DROP TABLE doc_mount_file_links');
  expect(hasMissingFolderRefs(db)).toBe(false);
});
