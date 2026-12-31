/**
 * A rename or `doc_move_file` in a folder-backed store, when another file is
 * saved at the destination after the check for a free path and before the move
 * (#1109). `fs.rename` replaced it and the tool reported success. Runs the real
 * tool, document core and disk move on a temporary folder; making the
 * destination's folder is the last step before the move, so the other file is
 * written there.
 *
 * Also a rename that changes only letter case, through the real path
 * resolver: on a disk that ignores case the new name resolves to the file
 * itself, and the rename was refused as taken.
 */

import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { renameDocument } from '@/lib/documents/core';
import { renameDocumentResponse } from '@/lib/documents/operator-doc-http';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveDocEditPath, type ResolvedPath } from '@/lib/doc-edit';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { postLibrarianMoveAnnouncement } from '@/lib/services/librarian-notifications/writer';
import { enabledStores } from '../../../../helpers/enabled-stores';

jest.mock('@/lib/doc-edit', () => ({
  ...jest.requireActual<typeof import('@/lib/doc-edit')>('@/lib/doc-edit'),
  resolveDocEditPath: jest.fn(),
}));
jest.mock('@/lib/doc-edit/reindex-file', () => ({ reindexSingleFile: jest.fn(async () => undefined) }));
jest.mock('@/lib/doc-edit/uri-producers', () => ({
  uriForResolvedPath: jest.fn(async (resolved: { relativePath: string }) => `qtap://test/${resolved.relativePath}`),
  docStoreUriFor: jest.fn(),
  buildDocStoreUriResolver: jest.fn(),
}));
jest.mock('@/lib/mount-index/link-groups', () => ({ reindexLinkGroupSiblings: jest.fn(async () => 0) }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn(async () => 'folder-1'), ensureFolderRows: jest.fn(async () => 'folder-1') }));
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianMoveAnnouncement: jest.fn(),
  documentHiddenFromCharacters: jest.fn(async () => false),
  contentHiddenFromCharacters: jest.fn(() => false),
}));

const moveLink = jest.fn();
let dir: string;

function resolved(relativePath: string): ResolvedPath {
  return {
    absolutePath: path.join(dir, relativePath),
    scope: 'document_store',
    mountPointId: 'mp-fs',
    mountPointName: 'Shelf',
    mountType: 'filesystem',
    relativePath,
  };
}

const read = (relativePath: string) => fs.readFile(path.join(dir, relativePath), 'utf-8');

function arriveAtDestination() {
  const realMkdir = fs.mkdir.bind(fs) as (...args: unknown[]) => Promise<string | undefined>;
  jest.spyOn(fs, 'mkdir').mockImplementation((async (...args: unknown[]) => {
    const made = await realMkdir(...args);
    await fs.writeFile(path.join(dir, 'notes/harbor.md'), 'theirs');
    return made;
  }) as never);
}

beforeEach(async () => {
  jest.clearAllMocks();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-move-race-'));
  await fs.mkdir(path.join(dir, 'drafts'));
  await fs.writeFile(path.join(dir, 'drafts/harbor.md'), 'mine');

  jest.mocked(resolveDocEditPath).mockImplementation(async (_scope, relativePath) => resolved(relativePath));
  moveLink.mockResolvedValue({ id: 'link-harbor' });
  const store = { id: 'mp-fs', name: 'Shelf', basePath: dir, mountType: 'filesystem', enabled: true, conversionStatus: 'idle' };
  jest.mocked(getRepositories).mockReturnValue({
    characters: {
      findById: jest.fn(async () => ({ id: 'char-1', name: 'Odalys' })),
      findByStorePointerRaw: jest.fn(async () => null),
    },
    chats: { findById: jest.fn(async () => null) },
    chatDocuments: { findByFilePath: jest.fn(async () => []) },
    docMountDocuments: { findByMountPointAndPath: jest.fn(async () => null) },
    docMountBlobs: { findByMountPointAndPath: jest.fn(async () => null) },
    docMountPoints: { findById: jest.fn(async () => store), ...enabledStores(jest.fn(async () => [store])), findAll: jest.fn(async () => [store]), refreshStats: jest.fn(async () => undefined) },
    docMountFileLinks: {
      moveLink,
      findByMountPointAndPath: jest.fn(async (_mp: string, relativePath: string) =>
        // As the index compares paths: letter case aside.
        relativePath.toLowerCase() === 'drafts/harbor.md'
          ? { id: 'link-harbor', fileId: 'file-1', fileType: 'markdown', relativePath }
          : null),
    },
  } as never);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

const move = () => executeDocEditTool(
  'doc_move_file',
  { scope: 'document_store', mount_point: 'Shelf', path: 'drafts/harbor.md', new_path: 'notes/harbor.md' },
  { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1' } as never,
);

describe('a file that arrives at the destination of a move on disk', () => {
  it('is kept by a rename, which leaves the source and its link where they are', async () => {
    arriveAtDestination();

    await expect(renameDocument(resolved('drafts/harbor.md'), resolved('notes/harbor.md')))
      .resolves.toEqual({ ok: false, reason: 'destination-taken' });

    expect(await read('notes/harbor.md')).toBe('theirs');
    expect(await read('drafts/harbor.md')).toBe('mine');
    expect(moveLink).not.toHaveBeenCalled();
  });

  it('is kept by doc_move_file, which refuses the move and announces nothing', async () => {
    arriveAtDestination();

    const result = await move();

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('Destination already exists: notes/harbor.md') });
    expect(await read('notes/harbor.md')).toBe('theirs');
    expect(await read('drafts/harbor.md')).toBe('mine');
    expect(postLibrarianMoveAnnouncement).not.toHaveBeenCalled();
  });

  it('does not come up for a free path: the file moves, its link with it, and the move is announced', async () => {
    const result = await move();

    expect(result).toMatchObject({ success: true });
    expect(await read('notes/harbor.md')).toBe('mine');
    await expect(read('drafts/harbor.md')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(moveLink).toHaveBeenCalledWith('link-harbor', expect.objectContaining({ relativePath: 'notes/harbor.md' }));
    expect(postLibrarianMoveAnnouncement).toHaveBeenCalledTimes(1);
  });
});

describe('a rename on disk that changes only letter case', () => {
  const operator = { userId: 'user-1', chatId: 'chat-1', operatorOverride: true };
  const inDrafts = async () => (await fs.readdir(path.join(dir, 'drafts'))).sort();
  const rename = (from: string, to: string) => executeDocEditTool(
    'doc_move_file',
    { scope: 'document_store', mount_point: 'Shelf', path: from, new_path: to },
    operator as never,
  );

  beforeEach(() => {
    jest.mocked(resolveDocEditPath).mockImplementation(
      jest.requireActual<typeof import('@/lib/doc-edit')>('@/lib/doc-edit').resolveDocEditPath,
    );
  });

  it('succeeds through doc_move_file, and the index entry takes the new spelling', async () => {
    const result = await rename('drafts/harbor.md', 'drafts/Harbor.md');

    expect(result).toMatchObject({ success: true });
    expect(await inDrafts()).toEqual(['Harbor.md']);
    expect(await read('drafts/Harbor.md')).toBe('mine');
    expect(moveLink).toHaveBeenCalledWith('link-harbor', expect.objectContaining({ relativePath: 'drafts/Harbor.md' }));
  });

  it('succeeds through the document routes', async () => {
    const from = await resolveDocEditPath('document_store', 'drafts/harbor.md', { ...operator, mountPoint: 'mp-fs' } as never);

    const outcome = await renameDocumentResponse(
      operator as never,
      from,
      { scope: 'document_store', mountPoint: 'mp-fs', oldFilePath: 'drafts/harbor.md', newFilePath: 'drafts/HARBOR.md' },
      { subject: 'document', fields: {} },
    );

    expect(outcome).toEqual({ ok: true });
    expect(await inDrafts()).toEqual(['HARBOR.md']);
  });

  it('still refuses a name another file has, however it is typed', async () => {
    await fs.writeFile(path.join(dir, 'drafts/quay.md'), 'theirs');
    const diskFoldsCase = await fs.access(path.join(dir, 'drafts/QUAY.md')).then(() => true, () => false);

    const result = await rename('drafts/harbor.md', diskFoldsCase ? 'drafts/Quay.md' : 'drafts/quay.md');

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('Destination already exists') });
    expect(await read('drafts/quay.md')).toBe('theirs');
    expect(await read('drafts/harbor.md')).toBe('mine');
  });

  it('refuses a second file whose name differs in case, where the disk keeps the two apart', async () => {
    await fs.writeFile(path.join(dir, 'drafts/Harbor.md'), 'theirs', { flag: 'wx' }).catch(() => undefined);
    if ((await inDrafts()).length < 2) return; // This disk has one file for both names.

    expect(await rename('drafts/harbor.md', 'drafts/Harbor.md')).toMatchObject({ success: false });
    expect(await read('drafts/Harbor.md')).toBe('theirs');
  });

  const canLinkSymbolically = process.platform !== 'win32';
  (canLinkSymbolically ? it : it.skip)('never renames the file a symbolic link leads to', async () => {
    await fs.mkdir(path.join(dir, 'kept'));
    await fs.writeFile(path.join(dir, 'kept/quay.md'), 'kept');
    await fs.symlink('../kept/quay.md', path.join(dir, 'drafts/quay.md'));

    // The link takes the new spelling, whether or not the disk tells `quay.md`
    // and `Quay.md` apart, and nothing is indexed for it (#1126).
    expect(await rename('drafts/quay.md', 'drafts/Quay.md')).toMatchObject({ success: true });
    expect(await fs.readdir(path.join(dir, 'kept'))).toEqual(['quay.md']);
    expect(await inDrafts()).toEqual(['Quay.md', 'harbor.md']);
    expect(await fs.readlink(path.join(dir, 'drafts/Quay.md'))).toBe('../kept/quay.md');
    expect(reindexSingleFile).not.toHaveBeenCalled();
    expect(moveLink).not.toHaveBeenCalled();

    // Moved beside the file it leads to, under that file's name in another
    // case, it is refused where the two names are one, and is a second entry
    // where they are not. The file keeps its name and text either way.
    const diskFoldsCase = await fs.access(path.join(dir, 'kept/QUAY.md')).then(() => true, () => false);
    expect(await rename('drafts/Quay.md', 'kept/Quay.md')).toMatchObject({ success: !diskFoldsCase });
    expect((await fs.readdir(path.join(dir, 'kept'))).sort()).toEqual(diskFoldsCase ? ['quay.md'] : ['Quay.md', 'quay.md']);
    expect(await read('kept/quay.md')).toBe('kept');
  });
});
