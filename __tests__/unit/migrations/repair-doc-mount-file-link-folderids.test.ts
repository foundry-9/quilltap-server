/**
 * repair-doc-mount-file-link-folderids-v1 (#753): the folder a link belongs
 * in is found whatever its case, so a link at `notes/a.md` reuses the folder
 * `Notes` instead of failing on the store's case-insensitive unique index.
 *
 * Guards: migrations/scripts/repair-doc-mount-file-link-folderids.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

import {
  ensureFolderPathSync,
  FOLDER_FIND_SQL,
  FOLDER_INSERT_SQL,
} from '../../../migrations/scripts/repair-doc-mount-file-link-folderids';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const MP = 'mount-1';
const NOW = '2026-02-01T00:00:00.000Z';

let db: any;

function ensure(dir: string): string | null {
  return ensureFolderPathSync(db, db.prepare(FOLDER_FIND_SQL), db.prepare(FOLDER_INSERT_SQL), MP, dir, NOW);
}

function folders(): Array<{ id: string; parentId: string | null; name: string; path: string }> {
  return db.prepare('SELECT id, parentId, name, path FROM doc_mount_folders ORDER BY path').all();
}

beforeEach(() => {
  db = new Database(':memory:');
  // The table and the runtime's rule: one folder per name, case-insensitively, under a parent.
  db.exec(`
    CREATE TABLE "doc_mount_folders" (
      "id" TEXT PRIMARY KEY, "mountPointId" TEXT NOT NULL, "parentId" TEXT,
      "name" TEXT NOT NULL, "path" TEXT NOT NULL, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "idx_doc_mount_folders_parent_name_nocase"
      ON "doc_mount_folders" ("mountPointId", COALESCE("parentId", ''), "name" COLLATE NOCASE);
  `);
});

afterEach(() => {
  db.close();
});

describe('ensureFolderPathSync', () => {
  it('reuses a folder that differs only by case', () => {
    db.prepare(FOLDER_INSERT_SQL).run('f-notes', MP, null, 'Notes', 'Notes', NOW, NOW);

    expect(ensure('notes')).toBe('f-notes');
    expect(folders()).toHaveLength(1);
  });

  it('builds a child under the existing folder\'s own spelling', () => {
    db.prepare(FOLDER_INSERT_SQL).run('f-notes', MP, null, 'Notes', 'Notes', NOW, NOW);

    const leaf = ensure('notes/drafts');

    const rows = folders();
    expect(rows).toHaveLength(2);
    const child = rows.find((r) => r.id === leaf);
    expect(child).toMatchObject({ parentId: 'f-notes', name: 'drafts', path: 'Notes/drafts' });
    // A second link in the same place finds both.
    expect(ensure('NOTES/Drafts')).toBe(leaf);
    expect(folders()).toHaveLength(2);
  });

  it('creates what is missing and returns null for the root', () => {
    const leaf = ensure('a/b');
    expect(folders().map((r) => r.path)).toEqual(['a', 'a/b']);
    expect(folders().find((r) => r.path === 'a/b')?.id).toBe(leaf);
    expect(ensure('')).toBeNull();
    expect(ensure('.')).toBeNull();
  });
});
