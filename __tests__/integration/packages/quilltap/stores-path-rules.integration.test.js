/**
 * `quilltap stores` follows the server's path rules (S16.P1):
 *   - path equality is ASCII case-insensitive (`COLLATE NOCASE`);
 *   - folder membership treats `_` and `%` literally, with the same case rule;
 *   - `stores read` cleans its typed path (`./`, `//`, backslashes, traversal);
 *   - once a file is found, previews and reads report its stored spelling.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');

const { buildFixtureInstance, insert, BIN, IDS } = require('../../../helpers/cli-fixture-instance');

const T = '2026-12-06T05:09:12.000Z';
const DRAFTS_STORE = 'cc220000-0000-4000-8000-000000000001';
const SHELF_STORE = 'cc330000-0000-4000-8000-000000000002';

const NOTES_CONTENT = '# Notes\nThe astrolabe sits beside the inkwell.\n';
const PLAN_CONTENT = '# Plan\nChart the eastern harbor.\n';

let fixture;
let shelfDir;
let seq = 0;

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function addDbFile(db, mountPointId, relativePath, content) {
  seq += 1;
  const fileId = `file-path-rules-${seq}`;
  const linkId = `link-path-rules-${seq}`;
  const docId = `doc-path-rules-${seq}`;
  const hash = sha256(content);
  const bytes = Buffer.byteLength(content, 'utf8');
  insert(db, 'doc_mount_files', {
    id: fileId,
    sha256: hash,
    fileSizeBytes: bytes,
    fileType: 'markdown',
    source: 'database',
    createdAt: T,
    updatedAt: T,
  });
  insert(db, 'doc_mount_file_links', {
    id: linkId,
    fileId,
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    lastModified: T,
    createdAt: T,
    updatedAt: T,
  });
  insert(db, 'doc_mount_documents', {
    id: docId,
    fileId,
    content,
    contentSha256: hash,
    plainTextLength: content.length,
    createdAt: T,
    updatedAt: T,
  });
}

function addFolder(db, mountPointId, folderPath) {
  seq += 1;
  insert(db, 'doc_mount_folders', {
    id: `folder-path-rules-${seq}`,
    mountPointId,
    name: path.posix.basename(folderPath),
    path: folderPath,
    createdAt: T,
    updatedAt: T,
  });
}

function runCli(args) {
  return spawnSync(process.execPath, [BIN, ...args, '-d', fixture.root], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: fixture.root,
      USERPROFILE: fixture.root,
      APPDATA: fixture.root,
      NO_COLOR: '1',
    },
  });
}

beforeAll(() => {
  fixture = buildFixtureInstance();
  shelfDir = path.join(fixture.root, 'shelf');
  fs.mkdirSync(shelfDir, { recursive: true });
  fs.writeFileSync(path.join(shelfDir, 'Plan.md'), PLAN_CONTENT, 'utf8');

  const db = new Database(path.join(fixture.root, 'data', 'quilltap-mount-index.db'));
  try {
    // Files and folders in Notes (IDS.store).
    addDbFile(db, IDS.store, 'Notes.md', NOTES_CONTENT);
    addDbFile(db, IDS.store, 'Act_1/one.md', 'Act 1 scene one\n');
    addDbFile(db, IDS.store, 'Act_1/sub/three.md', 'Act 1 sub scene three\n');
    addDbFile(db, IDS.store, 'ActX1/two.md', 'Act X1 scene two\n');
    addDbFile(db, IDS.store, 'ActX1/sub/four.md', 'Act X1 sub scene four\n');

    for (const folder of ['Lore', 'Act_1', 'Act_1/sub', 'ActX1', 'ActX1/sub']) {
      addFolder(db, IDS.store, folder);
    }

    // A file and a folder whose names differ only in letter case.
    addDbFile(db, IDS.store, 'Clash', 'A file named Clash\n');
    addFolder(db, IDS.store, 'clash');
    addDbFile(db, IDS.store, 'clash/in.md', 'Inside the folder\n');
    // The same, where the folder is empty.
    addDbFile(db, IDS.store, 'Blank', 'A file named Blank\n');
    addFolder(db, IDS.store, 'blank');
    // The same, where the folder has no row of its own.
    addDbFile(db, IDS.store, 'Imp', 'A file named Imp\n');
    addDbFile(db, IDS.store, 'imp/in.md', 'Inside the folder without a row\n');
    // The same, where the store also spells the folder in another way, first.
    addDbFile(db, IDS.store, 'Mix', 'A file named Mix\n');
    addDbFile(db, IDS.store, 'MIX/a.md', 'Under the other spelling\n');
    addDbFile(db, IDS.store, 'mix/b.md', 'Under the spelling that is typed\n');
    // Two folder rows whose paths differ only in letter case.
    addFolder(db, IDS.store, 'PAIR');
    addFolder(db, IDS.store, 'pair');
    // An empty folder with no file of that name, and one named as a picture would be stored.
    addFolder(db, IDS.store, 'Void');
    addFolder(db, IDS.store, 'Snap.webp');

    // Second database store: Drafts, with only ActX1/two.md and no folder rows.
    insert(db, 'doc_mount_points', {
      id: DRAFTS_STORE,
      name: 'Drafts',
      basePath: '',
      mountType: 'database',
      createdAt: T,
      updatedAt: T,
    });
    addDbFile(db, DRAFTS_STORE, 'ActX1/two.md', 'Draft X1 two\n');

    // Third store: Shelf, filesystem-backed, with Plan.md on disk and no document row.
    insert(db, 'doc_mount_points', {
      id: SHELF_STORE,
      name: 'Shelf',
      basePath: shelfDir,
      mountType: 'filesystem',
      createdAt: T,
      updatedAt: T,
    });
    const planHash = sha256(PLAN_CONTENT);
    insert(db, 'doc_mount_files', {
      id: 'file-shelf-plan',
      sha256: planHash,
      fileSizeBytes: Buffer.byteLength(PLAN_CONTENT, 'utf8'),
      fileType: 'markdown',
      source: 'filesystem',
      createdAt: T,
      updatedAt: T,
    });
    insert(db, 'doc_mount_file_links', {
      id: 'link-shelf-plan',
      fileId: 'file-shelf-plan',
      mountPointId: SHELF_STORE,
      relativePath: 'Plan.md',
      fileName: 'Plan.md',
      lastModified: T,
      createdAt: T,
      updatedAt: T,
    });
    // A pair only a case-sensitive disk can hold, so it is in the index alone.
    insert(db, 'doc_mount_file_links', {
      id: 'link-shelf-case',
      fileId: 'file-shelf-plan',
      mountPointId: SHELF_STORE,
      relativePath: 'Case',
      fileName: 'Case',
      lastModified: T,
      createdAt: T,
      updatedAt: T,
    });
    addFolder(db, SHELF_STORE, 'case');
  } finally {
    db.close();
  }
});

afterAll(() => fixture.cleanup());

describe('quilltap stores path rules (S16.P1)', () => {
  describe('previews find existing files in any letter case', () => {
    it('write --dry-run refuses overwriting Notes.md when typed as notes.md', () => {
      const r = runCli(['stores', 'write', '--dry-run', '--json', 'Notes', 'notes.md', '--content', 'hi']);
      expect(r.status).toBe(0);
      const { data } = JSON.parse(r.stdout);
      expect(data.target).toMatchObject({ path: 'Notes.md', kind: 'file' });
      expect(data.refused).toBe(true);
      expect(data).not.toHaveProperty('requestedPath');
    });

    it('write --dry-run --force reports overwriting Notes.md in JSON and text', () => {
      const rJson = runCli(['stores', 'write', '--dry-run', '--force', '--json', 'Notes', 'notes.md', '--content', 'hi']);
      expect(rJson.status).toBe(0);
      const { data } = JSON.parse(rJson.stdout);
      expect(data.target).toMatchObject({ path: 'Notes.md', kind: 'file' });
      expect(data.refused).toBe(false);
      expect(data).not.toHaveProperty('requestedPath');

      const rText = runCli(['stores', 'write', '--dry-run', '--force', 'Notes', 'notes.md', '--content', 'hi']);
      expect(rText.status).toBe(0);
      expect(rText.stdout).toContain('Would overwrite Notes:Notes.md');
    });

    it('delete --dry-run finds Notes.md when typed as notes.md', () => {
      const r = runCli(['stores', 'delete', '--dry-run', '--json', 'Notes', 'notes.md']);
      expect(r.status).toBe(0);
      const { data } = JSON.parse(r.stdout);
      expect(data.target).toMatchObject({ path: 'Notes.md', kind: 'file' });
    });
  });

  describe('stores read cleans its path and ignores ASCII letter case', () => {
    it.each(['notes.md', './notes.md', './Notes.md'])('reads Notes:%s raw and rendered, reporting Notes.md', (typed) => {
      for (const extra of [[], ['--rendered']]) {
        const rText = runCli(['stores', 'read', ...extra, 'Notes', typed]);
        expect(rText.status).toBe(0);
        expect(rText.stdout).toBe(NOTES_CONTENT);

        const rJson = runCli(['stores', 'read', ...extra, '--json', 'Notes', typed]);
        expect(rJson.status).toBe(0);
        const { data } = JSON.parse(rJson.stdout);
        expect(data.path).toBe('Notes.md');
        expect(data.content).toBe(NOTES_CONTENT);
      }
    });

    it('reads a filesystem-backed file by its stored spelling on disk', () => {
      const rText = runCli(['stores', 'read', 'Shelf', 'plan.md']);
      expect(rText.status).toBe(0);
      expect(rText.stdout).toBe(PLAN_CONTENT);

      const rJson = runCli(['stores', 'read', '--json', 'Shelf', 'plan.md']);
      expect(rJson.status).toBe(0);
      const { data } = JSON.parse(rJson.stdout);
      expect(data.path).toBe('Plan.md');
      expect(data.content).toBe(PLAN_CONTENT);
    });

    it('rejects path traversal with exit 2', () => {
      const r = runCli(['stores', 'read', 'Notes', '../x.md']);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('Path traversal not allowed');
    });
  });

  describe('folder lookups treat _ and % literally and ignore ASCII letter case', () => {
    it('ls -R and files --folder list only Act_1 files', () => {
      const rLs = runCli(['stores', 'ls', '-R', '--json', 'Notes', 'Act_1']);
      expect(rLs.status).toBe(0);
      expect(JSON.parse(rLs.stdout).data.map((e) => e.relativePath)).toEqual([
        'Act_1/one.md',
        'Act_1/sub/three.md',
      ]);

      const rFiles = runCli(['stores', 'files', '--json', 'Notes', '--folder', 'Act_1']);
      expect(rFiles.status).toBe(0);
      expect(JSON.parse(rFiles.stdout).data.map((e) => e.relativePath)).toEqual([
        'Act_1/one.md',
        'Act_1/sub/three.md',
      ]);
    });

    it('ls lists only immediate children of Act_1', () => {
      const r = runCli(['stores', 'ls', '--json', 'Notes', 'Act_1']);
      expect(r.status).toBe(0);
      const entries = JSON.parse(r.stdout).data;
      expect(entries.filter((e) => e.type === 'folder').map((e) => e.path)).toEqual(['Act_1/sub']);
      expect(entries.filter((e) => e.type === 'file').map((e) => e.relativePath)).toEqual(['Act_1/one.md']);
    });

    it('tree lists only Act_1 children', () => {
      const r = runCli(['stores', 'tree', '--json', 'Notes', 'Act_1']);
      expect(r.status).toBe(0);
      const { data } = JSON.parse(r.stdout);
      expect(data.children.map((c) => c.name)).toEqual(['sub', 'one.md']);
      expect(data.children[0].children.map((c) => c.name)).toEqual(['three.md']);
    });

    it('rmdir --dry-run does not mistake ActX1 for Act_1', () => {
      const rJson = runCli(['stores', 'rmdir', '--dry-run', '--json', 'Drafts', 'Act_1']);
      expect(rJson.status).toBe(0);
      expect(JSON.parse(rJson.stdout).data.target.kind).toBe('none');

      const rText = runCli(['stores', 'rmdir', '--dry-run', 'Drafts', 'Act_1']);
      expect(rText.status).toBe(0);
      expect(rText.stdout).toContain('No folder at');
    });

    it('ls on missing Act_1 exits 3 even when ActX1 exists', () => {
      const r = runCli(['stores', 'ls', 'Drafts', 'Act_1']);
      expect(r.status).toBe(3);
    });

    it('ls finds folder Lore when typed as lore', () => {
      const r = runCli(['stores', 'ls', 'Notes', 'lore']);
      expect(r.status).toBe(0);
    });
  });

  describe('a file and a folder whose names differ only in letter case', () => {
    const data = (args) => {
      const r = runCli(['stores', args[0], '--json', ...args.slice(1)]);
      expect(r.status).toBe(0);
      return JSON.parse(r.stdout).data;
    };
    const text = (args) => {
      const r = runCli(['stores', ...args]);
      expect(r.status).toBe(0);
      return r.stdout;
    };

    // `clash` has a folder row; `imp` is only the folder part of a stored path.
    describe.each([['Clash', 'clash'], ['Imp', 'imp']])('file %s, folder %s', (file, folder) => {
      it('ls, tree and rmdir --dry-run reach the folder when it is typed exactly as stored', () => {
        expect(data(['ls', 'Notes', folder]).map((e) => e.relativePath)).toEqual([`${folder}/in.md`]);
        expect(data(['tree', 'Notes', folder]).children.map((c) => c.name)).toEqual(['in.md']);
        expect(data(['rmdir', '--dry-run', 'Notes', folder]).target)
          .toMatchObject({ kind: 'folder', path: folder, files: 1 });
      });

      it('ls and tree take the file when the file is typed exactly, or neither is', () => {
        for (const typed of [file, file.toUpperCase()]) {
          expect(data(['ls', 'Notes', typed]).map((e) => e.relativePath)).toEqual([file]);
          const rTree = runCli(['stores', 'tree', 'Notes', typed]);
          expect(rTree.status).toBe(2);
          expect(rTree.stderr).toContain('is a file, not a folder');
        }
      });

      it.each([folder, file, file.toUpperCase()])('write, delete and copy --dry-run of %s name the file', (typed) => {
        const target = { kind: 'file', path: file };

        const refused = data(['write', '--dry-run', 'Notes', typed, '--content', 'hi']);
        expect(refused).toMatchObject({ target, refused: true });
        expect(refused).not.toHaveProperty('requestedPath');
        expect(data(['write', '--dry-run', '--force', 'Notes', typed, '--content', 'hi']))
          .toMatchObject({ target, refused: false });
        expect(text(['write', '--dry-run', '--force', 'Notes', typed, '--content', 'hi']))
          .toContain(`Would overwrite Notes:${file}`);

        expect(data(['delete', '--dry-run', 'Notes', typed]).target).toMatchObject(target);
        expect(text(['delete', '--dry-run', 'Notes', typed])).toContain(`Would delete Notes:${file}`);

        expect(data(['copy', '--dry-run', 'Notes', typed, 'Drafts', 'new.md']).source).toMatchObject(target);
        expect(data(['copy', '--dry-run', 'Notes', 'Notes.md', 'Notes', typed]))
          .toMatchObject({ target, refused: true });
        expect(data(['copy', '--dry-run', '--force', 'Notes', 'Notes.md', 'Notes', typed]))
          .toMatchObject({ target, refused: false });
      });
    });

    it('ls finds a folder without a row by any path that spells it as typed', () => {
      expect(data(['ls', 'Notes', 'mix']).map((e) => e.relativePath)).toEqual(['MIX/a.md', 'mix/b.md']);
      expect(data(['ls', 'Notes', 'mIx']).map((e) => e.relativePath)).toEqual(['Mix']);
    });

    it('rmdir --dry-run of a file that has no folder row beside it names the file', () => {
      for (const typed of ['Imp', 'IMP']) {
        expect(data(['rmdir', '--dry-run', 'Notes', typed]).target).toMatchObject({ kind: 'file', path: 'Imp' });
      }
    });

    it.each(['blank', 'Blank', 'BLANK'])(
      'rmdir --dry-run of %s names the folder the server would remove from a database-backed store',
      (typed) => {
        expect(data(['rmdir', '--dry-run', 'Notes', typed]).target)
          .toMatchObject({ kind: 'folder', path: 'blank', files: 0, folders: 0 });
        expect(text(['rmdir', '--dry-run', 'Notes', typed])).toContain('Would remove the empty folder Notes:blank.');
      },
    );

    it('rmdir --dry-run in a folder-backed store goes by the exact spelling, as the disk does', () => {
      expect(data(['rmdir', '--dry-run', 'Shelf', 'Case']).target).toMatchObject({ kind: 'file', path: 'Case' });
      expect(data(['rmdir', '--dry-run', 'Shelf', 'case']).target).toMatchObject({ kind: 'folder', path: 'case' });
    });
  });

  describe('a write or copy that finds only a folder at the path keeps the typed name', () => {
    const run = (args) => {
      const r = runCli(['stores', ...args]);
      expect(r.status).toBe(0);
      return r.stdout;
    };

    // The server makes a file of the name typed; the folder's spelling is not its name.
    describe.each([['lore', 'Lore'], ['./void', 'Void']])('%s beside the folder %s', (typed, folder) => {
      const name = typed.replace('./', '');

      it.each([[[]], [['--force']]])('write --dry-run %j', (force) => {
        const args = ['write', '--dry-run', ...force, 'Notes', typed, '--content', 'hi'];
        expect(run(args)).toContain(`Would write Notes:${name} (2 B).`);
        const { data } = JSON.parse(run([...args, '--json']));
        expect(data).toMatchObject({ target: { kind: 'folder', path: name }, refused: false });
        expect(data).not.toHaveProperty('requestedPath');
      });

      it.each([[[]], [['--force']]])('copy --dry-run %j', (force) => {
        const args = ['copy', '--dry-run', ...force, 'Notes', 'Notes.md', 'Notes', typed];
        expect(run(args)).toMatch(new RegExp(`Would copy Notes:Notes\\.md \\(.*\\) to Notes:${name}\\.`));
        const { data } = JSON.parse(run([...args, '--json']));
        expect(data).toMatchObject({ target: { kind: 'folder', path: name }, refused: false });
        expect(data).not.toHaveProperty('requestedPath');
      });

      it('delete and rmdir --dry-run describe the folder by its stored name', () => {
        expect(run(['delete', '--dry-run', 'Notes', typed])).toContain(`Notes:${folder} (a folder:`);
        expect(run(['rmdir', '--dry-run', 'Notes', typed])).toContain(`Would remove the empty folder Notes:${folder}.`);
      });
    });

    it('a picture the store would rename gets its own new name, not the folder\'s', () => {
      const args = ['write', '--dry-run', 'Notes', 'snap.png', '--content', 'hi'];
      const lines = run(args);
      expect(lines).toContain('snap.png would be stored as snap.webp');
      expect(lines).toContain('Would write Notes:snap.webp (2 B).');
      expect(JSON.parse(run([...args, '--json'])).data)
        .toMatchObject({ target: { path: 'snap.webp' }, requestedPath: 'snap.png', refused: false });
    });
  });

  it.each(['PAIR', 'pair'])('of two folders that differ only in letter case, %s is the one spelled so', (typed) => {
    const r = runCli(['stores', 'rmdir', '--dry-run', '--json', 'Notes', typed]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).data.target).toMatchObject({ kind: 'folder', path: typed });
  });
});
