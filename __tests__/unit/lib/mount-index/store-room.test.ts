/**
 * One path of a database store is a file or a folder, not both (refactor 5.1,
 * S8.P7). `assertRoomInStore` and `assertRoomToSave` (`folder-paths.ts`) say so.
 * The fence fails when a function writes a store's links or folder rows and
 * neither asks them nor has a reason not to. What the refusal does is in
 * `__tests__/integration/lib/mount-index/file-or-folder.integration.test.ts`.
 */

import ts from 'typescript';
import { defineFence, enclosingFunction, hitAt, type FenceFile } from '../../../helpers/fence';
import { useFakeRepositories } from '../../../helpers/fake-repositories';
import { assertRoomInStore, ensureFolderPath, findInTheWay } from '@/lib/mount-index/folder-paths';
import { getRepositories } from '@/lib/repositories/factory';

/** The writers beneath every door: a new link, a link's new place, a folder row. */
const RAW_WRITE = /\.(?:linkBlobContent|linkDocumentContent|addLinkAt|moveLink)\s*\(|\bdocMountFolders\.(?:create|update)\s*\(|\bdocMountBlobs\.create\s*\(/g;
const ASKS = /\bassertRoom(?:InStore|ToSave|ForFolder)\s*\(|\bBundledPathRoom\.of\s*\(|\bwithAlbumPath\s*\(/;

/** The text of the function of the module, or the method, that the write is in. */
function outermostFunction(file: FenceFile, index: number): string {
  const tree = file.ast();
  let around: ts.Node = tree.statements.find((statement) => index >= statement.getStart() && index < statement.end) ?? tree;
  if (ts.isClassDeclaration(around)) around = around.members.find((member) => index >= member.getStart() && index < member.end) ?? around;
  return file.code.slice(around.getStart(), around.end);
}

defineFence({
  name: 'writes of links and folder rows without a question about room',
  door: 'assertRoomToSave, or assertRoomInStore for what is new at a path (lib/mount-index/folder-paths.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/database-store.ts', 'lib/mount-index/store-file.ts', 'lib/mount-index/folder-paths.ts', 'lib/import/quilltap-import/import-document-stores.ts'],
  find: (file) => [...file.code.matchAll(RAW_WRITE)]
    .filter((match) => !ASKS.test(outermostFunction(file, match.index)))
    .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) })),
  allowed: {
    'lib/backup/restore/restore.ts': 'a restore brings the rows back as they were, a pair included',
    'lib/database/repositories/doc-mount-blobs.repository.ts': 'the importer\'s one-call write; the importer asks',
    'lib/database/repositories/doc-mount-file-links.repository.ts': 'the writers themselves (S8.P22 moves the check into their transaction)',
    'lib/mount-index/conversion.ts': 'Convert writes what the folder and the index hold, and a pair can come out of it, of an upload and a folder on disk with one path; left to the row that rewrites the conversions',
    'lib/mount-index/folder-store-index.ts': 'a folder-backed store, where the disk keeps the rule',
    'lib/mount-index/scanner.ts': 'a folder-backed store, where the disk keeps the rule',
  },
  catches: ["async function asks() { await assertRoomToSave(id, path); }\nasync function other() { await repos.docMountFileLinks.moveLink(id, dest); }", 'await repos.docMountFileLinks.moveLink(id, dest);', 'await repos.docMountFolders.create({ path });', 'await links.linkDocumentContent(input);'],
  passes: [
    "async function move() { await assertRoomInStore(id, path, 'file'); await repos.docMountFileLinks.moveLink(link, dest); }",
    '// docMountFolders.create({ path })',
    'await repos.docMountFolders.findById(id);',
  ],
});

describe('findInTheWay', () => {
  const at = { file: (p: string) => p === 'Lore', folder: (p: string) => p === 'Maps' };
  it.each([
    ['Maps', 'file', 'folder-there', 'Maps'],
    ['Lore', 'folder', 'file-there', 'Lore'],
    ['Lore/Inner/a.md', 'file', 'below-file', 'Lore'],
    ['Lore/Inner', 'folder', 'below-file', 'Lore'],
  ] as const)('%s as a %s: %s', async (path, as, reason, inTheWay) => {
    expect(await findInTheWay(path, as, at)).toEqual({ path: inTheWay, reason });
  });
  it.each([['Lore', 'file'], ['Maps', 'folder'], ['Maps/a.md', 'file'], ['Lorelei/a.md', 'file']] as const)('%s as a %s has room', async (path, as) => {
    expect(await findInTheWay(path, as, at)).toBeNull();
  });
});

it('a job sees the folder it has just made, which no read shows yet', async () => {
  const repos = useFakeRepositories({
    docMountPoints: { findById: async () => ({ id: 'store-1', mountType: 'database' }) },
    docMountFolders: { findByMountPointAndPath: async () => null },
    docMountFileLinks: { findByMountPointAndPath: async () => null },
  } as never);
  await repos.inJobChild(async () => {
    await ensureFolderPath('store-1', 'Lore');
    await expect(assertRoomInStore('store-1', 'lore', 'file')).rejects.toMatchObject({ code: 'PATH_TAKEN', noRoom: 'folder-there' });
  });
});

it('asks nothing of a folder-backed store', async () => {
  useFakeRepositories({ docMountPoints: { findById: async () => ({ id: 'store-1', mountType: 'filesystem' }) } } as never);
  await expect(assertRoomInStore('store-1', 'Lore/a.md', 'file')).resolves.toBeUndefined();
});

describe('a job sees what it has moved, which no read shows yet', () => {
  /** A store with the file `Lore` and the folder `Maps`. */
  const stored = () => {
    const links = [{ id: 'link-lore', mountPointId: 'store-1', relativePath: 'Lore' }];
    const folders = [{ id: 'folder-maps', mountPointId: 'store-1', path: 'Maps', name: 'Maps', parentId: null }];
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    return useFakeRepositories({
      docMountPoints: { findById: async () => ({ id: 'store-1', mountType: 'database' }) },
      docMountFolders: {
        findByMountPointAndPath: async (_store: string, at: string) => folders.find((folder) => same(folder.path, at)) ?? null,
        findById: async (id: string) => folders.find((folder) => folder.id === id) ?? null,
      },
      docMountFileLinks: {
        findByMountPointAndPath: async (_store: string, at: string) => links.find((link) => same(link.relativePath, at)) ?? null,
        findByMountPointId: async () => links,
      },
    } as never);
  };
  const moveFileTo = (relativePath: string, mountPointId = 'store-1') =>
    getRepositories().docMountFileLinks.moveLink('link-lore', { mountPointId, relativePath, fileName: relativePath, folderId: null });
  const moveFolderTo = (at: string) =>
    getRepositories().docMountFolders.update('folder-maps', { path: at, name: at, parentId: null });

  it.each([['Lore.md', 'store-1'], ['Lore', 'store-2']])('a file moved away to %s of %s leaves its path to a folder', async (to, store) => {
    await stored().inJobChild(async () => {
      await expect(assertRoomInStore('store-1', 'Lore', 'folder')).rejects.toMatchObject({ noRoom: 'file-there' });
      await moveFileTo(to, store);
      await expect(ensureFolderPath('store-1', 'Lore')).resolves.toEqual(expect.any(String));
      await expect(assertRoomInStore('store-1', 'Lore/a.md', 'file')).resolves.toBeUndefined();
    });
  });

  it('a change of its letter case does not', async () => {
    await stored().inJobChild(async () => {
      await moveFileTo('LORE');
      await expect(assertRoomInStore('store-1', 'Lore', 'folder')).rejects.toMatchObject({ noRoom: 'file-there' });
    });
  });

  it('a folder moved away leaves its path to a file, also one the job had asked for', async () => {
    await stored().inJobChild(async () => {
      await ensureFolderPath('store-1', 'Maps');
      await expect(assertRoomInStore('store-1', 'Maps', 'file')).rejects.toMatchObject({ noRoom: 'folder-there' });
      await moveFolderTo('Charts');
      await expect(assertRoomInStore('store-1', 'Maps', 'file')).resolves.toBeUndefined();
    });
  });

  it('and what is moved to a path has it', async () => {
    await stored().inJobChild(async () => {
      await moveFileTo('Tides');
      await moveFolderTo('Charts');
      await expect(assertRoomInStore('store-1', 'tides', 'folder')).rejects.toMatchObject({ noRoom: 'file-there' });
      await expect(assertRoomInStore('store-1', 'Tides/a.md', 'file')).rejects.toMatchObject({ noRoom: 'below-file' });
      await expect(assertRoomInStore('store-1', 'charts', 'file')).rejects.toMatchObject({ noRoom: 'folder-there' });
      await expect(assertRoomInStore('store-2', 'Charts', 'file')).resolves.toBeUndefined();
    });
  });
});
