/**
 * repair-doc-mount-missing-folder-refs-v1 (#1110): a link or a folder whose
 * folder row is gone is filed again by its own path.
 *
 * Guards: migrations/lib/missing-folder-refs.ts, which the migration and a
 * backup restore (#1118) both run.
 */

import path from 'path';

import {
  hasMissingFolderRefs,
  repairMissingFolderRefs,
} from '../../../migrations/lib/missing-folder-refs';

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

  expect(repairMissingFolderRefs(db, { stampUpdatedAt: true })).toEqual({ folders: 0, links: 3, skipped: 0 });

  expect(folderOf('harbor')).toBe('archive-2');
  expect(folders().find((f: any) => f.id === folderOf('pier'))).toMatchObject({ path: 'Letters', parentId: null });
  expect(folderOf('root')).toBeNull();
  expect(hasMissingFolderRefs(db)).toBe(false);
});

it('gives a folder whose parent is gone its parent back', () => {
  folder('old', 'archive-1', 'Archive/old');
  link('harbor', 'Archive/old/harbor.md', 'old');
  expect(hasMissingFolderRefs(db)).toBe(true);

  expect(repairMissingFolderRefs(db, { stampUpdatedAt: true })).toEqual({ folders: 1, links: 0, skipped: 0 });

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
  expect(repairMissingFolderRefs(db, { stampUpdatedAt: true })).toEqual({ folders: 0, links: 0, skipped: 0 });
});

it('gives a repaired row the current time, or keeps its own when asked', () => {
  const dateOf = (id: string) => db.prepare('SELECT updatedAt FROM doc_mount_file_links WHERE id = ?').get(id).updatedAt;
  link('harbor', 'Archive/harbor.md', 'gone');
  repairMissingFolderRefs(db, { stampUpdatedAt: false });
  expect(dateOf('harbor')).toBe(NOW);
  link('pier', 'Archive/pier.md', 'gone');
  repairMissingFolderRefs(db, { stampUpdatedAt: true });
  expect(dateOf('pier')).not.toBe(NOW);
});

it('leaves a row it cannot file, says so, and files the rest', () => {
  // A folder of that name is already under the parent, at another path.
  folder('archive', null, 'Archive');
  db.prepare('INSERT INTO doc_mount_folders VALUES (?, ?, ?, ?, ?, ?, ?)').run('stray', 'mount-1', 'archive', 'old', 'Elsewhere/old', NOW, NOW);
  folder('old', 'gone', 'Archive/old');
  link('harbor', 'Archive/harbor.md', 'gone');
  const onSkipped = jest.fn();

  expect(repairMissingFolderRefs(db, { stampUpdatedAt: false, onSkipped })).toEqual({ folders: 0, links: 1, skipped: 1 });
  expect(onSkipped).toHaveBeenCalledWith('folders', 'old', expect.objectContaining({ message: expect.stringContaining('UNIQUE') }));
  expect(folderOf('harbor')).toBe('archive');
});

it('has nothing to do before the tables exist', () => {
  db.exec('DROP TABLE doc_mount_file_links');
  expect(hasMissingFolderRefs(db)).toBe(false);
});
