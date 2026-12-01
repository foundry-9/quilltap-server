/**
 * Four doc_* handler guards:
 *
 *  - `doc_delete_blob` deletes only a blob: a path whose file is a document
 *    (or carries no blob bytes) is refused, the per-document write policy is
 *    honoured as it is by the other doc write tools, and the delete goes
 *    through the document core's one link delete (`deleteWithGC`).
 *  - `doc_write_blob` passes the same per-document write policy before it
 *    stores anything, and replaces a blob only: a path that holds a document,
 *    or a file kept outside the blob store, is refused.
 *  - `doc_open_document` refuses a URI that names no file (`qtap://general`);
 *    a new blank document is asked for only by omitting both `uri` and `path`.
 *  - `doc_close_document` closes the document it is given or reports that none
 *    matches; the chat leaves Document Mode only when nothing is left open.
 *
 * The mount resolution helpers are mocked; the handlers' own checks and the
 * real `assertCharacterMayWrite` run. `getRepositories` is globally mocked by
 * jest.setup and configured per test.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import { handleDeleteBlob, handleWriteBlob } from '../doc-edit/blob-handlers';
import { handleOpenDocument, handleCloseDocument } from '../doc-edit/document-ui-handlers';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import { getRepositories } from '@/lib/repositories/factory';
import { getAccessibleMountPoints } from '@/lib/doc-edit';
import {
  postLibrarianDeleteAnnouncement,
  postLibrarianBlobWriteAnnouncement,
} from '@/lib/services/librarian-notifications/writer';
import { transcodeBlobForStore } from '@/lib/mount-index/normalize-blob-image';

jest.mock('@/lib/doc-edit', () => {
  const actual = jest.requireActual('@/lib/doc-edit');
  return {
    ...actual,
    getAccessibleMountPoints: jest.fn(),
    resolveMountPointRef: jest.fn(async (ref: string) => ref),
  };
});

jest.mock('@/lib/tools/handlers/doc-edit/shared', () => {
  const actual = jest.requireActual('@/lib/tools/handlers/doc-edit/shared');
  return {
    ...actual,
    collectPeerCharacterIdsForReads: jest.fn(async () => []),
    actingCharacterIsOpaqueToVaults: jest.fn(async () => false),
    assertWriteDoesNotTargetPeerVault: jest.fn(async () => undefined),
    resolveActorOrigin: jest.fn(async () => undefined),
    docStoreUriFor: jest.fn(async () => 'qtap://Lore/x'),
  };
});

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianDeleteAnnouncement: jest.fn(),
  postLibrarianBlobWriteAnnouncement: jest.fn(),
}));

jest.mock('@/lib/mount-index/normalize-blob-image', () => ({
  transcodeBlobForStore: jest.fn(),
}));

const STORE = { id: 'mp-1', name: 'Lore' };
const ctx = { userId: 'u1', chatId: 'chat-1', characterId: 'c1', projectId: 'p1' };

let blobs: { findByMountPointAndPath: jest.Mock; create: jest.Mock };
let documents: { findByFileId: jest.Mock };
let links: { findByMountPointAndPath: jest.Mock; deleteWithGC: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  blobs = {
    findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockImplementation(async (input: { relativePath: string; storedMimeType: string; sha256: string; data: Buffer }) => ({
      relativePath: input.relativePath,
      storedMimeType: input.storedMimeType,
      sizeBytes: input.data.length,
      sha256: input.sha256,
    })),
  };
  // Stored as given: no transcode, so the path the caller typed is the path stored.
  jest.mocked(transcodeBlobForStore).mockImplementation(async (input) => ({
    data: input.data,
    storedMimeType: input.mimeType,
    sha256: 'sha-of-bytes',
  }) as never);
  documents = { findByFileId: jest.fn().mockResolvedValue(null) };
  links = {
    findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    deleteWithGC: jest.fn().mockResolvedValue({ fileId: 'f', fileGC: true }),
  };
  jest.mocked(getRepositories).mockReturnValue({
    docMountBlobs: blobs,
    docMountDocuments: documents,
    docMountFileLinks: links,
    // The managed-file gates ask whose store this is; here, no one's.
    characters: { findByStorePointerRaw: jest.fn().mockResolvedValue(null) },
    projects: { findByStorePointerRaw: jest.fn().mockResolvedValue(null) },
    groups: { findByStorePointerRaw: jest.fn().mockResolvedValue(null) },
  } as never);
  jest.mocked(getAccessibleMountPoints).mockResolvedValue([STORE] as never);
});

describe('doc_delete_blob', () => {
  it('refuses a document path and deletes nothing', async () => {
    links.findByMountPointAndPath.mockResolvedValue({ id: 'l1', fileId: 'f1', relativePath: 'Notes/a.md' });

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'Notes/a.md' }, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Not a blob: .*doc_delete_file/);
    expect(result.error).not.toMatch(/is a document/);
    expect(links.deleteWithGC).not.toHaveBeenCalled();
    expect(postLibrarianDeleteAnnouncement).not.toHaveBeenCalled();
  });

  it('refuses a file that carries both blob bytes and a document', async () => {
    blobs.findByMountPointAndPath.mockResolvedValue({ fileId: 'f2', relativePath: 'Notes/b.md' });
    documents.findByFileId.mockResolvedValue({ id: 'd2', fileId: 'f2' });

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'Notes/b.md' }, ctx);

    expect(result.error).toMatch(/Not a blob: Notes\/b\.md is a document; use the document tools/);
    expect(links.deleteWithGC).not.toHaveBeenCalled();
  });

  it('says nothing of what a character_read:false file is', async () => {
    // "Not a blob: … is a document" told a character that a document it may
    // not see exists at the path. The gates answer first, as for every write.
    links.findByMountPointAndPath.mockResolvedValue({
      id: 'l9', fileId: 'f9', relativePath: 'Notes/private.md', allowCharacterRead: false, allowCharacterWrite: false,
    });
    documents.findByFileId.mockResolvedValue({ id: 'd9', fileId: 'f9' });

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'Notes/private.md' }, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/File not found/);
    expect(result.error).not.toMatch(/document|blob/i);
    expect(links.deleteWithGC).not.toHaveBeenCalled();
  });

  it('honours character_write:false on a blob', async () => {
    blobs.findByMountPointAndPath.mockResolvedValue({ fileId: 'f3', relativePath: 'images/map.webp' });
    links.findByMountPointAndPath.mockResolvedValue({ allowCharacterRead: true, allowCharacterWrite: false });

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'images/map.webp' }, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/read-only to characters/);
    expect(links.deleteWithGC).not.toHaveBeenCalled();
  });

  it('deletes a blob by its stored path, through the link delete', async () => {
    blobs.findByMountPointAndPath.mockResolvedValue({ fileId: 'f4', relativePath: 'images/Map.webp' });
    links.findByMountPointAndPath.mockResolvedValue({ id: 'l4', fileId: 'f4', relativePath: 'images/Map.webp' });

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'images/map.webp' }, ctx);

    expect(result.success).toBe(true);
    expect(links.findByMountPointAndPath).toHaveBeenLastCalledWith('mp-1', 'images/Map.webp');
    expect(links.deleteWithGC).toHaveBeenCalledWith('l4');
    expect(postLibrarianDeleteAnnouncement).toHaveBeenCalled();
  });

  it('reports success in the job child, where the link delete is buffered', async () => {
    // The child proxy buffers a write and hands back undefined; the delete
    // commits in the parent, so it must not be reported as "Blob not found".
    blobs.findByMountPointAndPath.mockResolvedValue({ fileId: 'f5', relativePath: 'images/x.webp' });
    links.findByMountPointAndPath.mockResolvedValue({ id: 'l5', fileId: 'f5', relativePath: 'images/x.webp' });
    links.deleteWithGC.mockResolvedValue(undefined);

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'images/x.webp' }, ctx);

    expect(result.success).toBe(true);
    expect(links.deleteWithGC).toHaveBeenCalledWith('l5');
  });
});

describe('doc_write_blob', () => {
  const payload = { data_base64: Buffer.from('bytes').toString('base64'), mime_type: 'application/pdf' };

  it('stores a blob at a free path', async () => {
    const result = await handleWriteBlob({ mount_point: 'Lore', path: 'scans/deed.pdf', ...payload } as never, ctx);

    expect(result.success).toBe(true);
    expect(blobs.create).toHaveBeenCalledWith(expect.objectContaining({ mountPointId: 'mp-1', relativePath: 'scans/deed.pdf' }));
    expect(postLibrarianBlobWriteAnnouncement).toHaveBeenCalled();
  });

  it('reports the size in the job child, where the write is buffered and comes back without one', async () => {
    blobs.create.mockImplementation(async (input: { relativePath: string; storedMimeType: string; sha256: string }) => ({
      relativePath: input.relativePath,
      storedMimeType: input.storedMimeType,
      sha256: input.sha256,
    }));

    const result = await handleWriteBlob({ mount_point: 'Lore', path: 'scans/deed.pdf', ...payload } as never, ctx);

    expect(result.result?.size_bytes).toBe(Buffer.from('bytes').length);
    expect(result.formattedText).toContain('(5 bytes, application/pdf)');
    expect(postLibrarianBlobWriteAnnouncement).toHaveBeenCalledWith(expect.objectContaining({ sizeBytes: 5 }));
  });

  it('replaces a blob the character may write', async () => {
    blobs.findByMountPointAndPath.mockResolvedValue({ fileId: 'f6', relativePath: 'scans/deed.pdf' });
    links.findByMountPointAndPath.mockResolvedValue({
      id: 'l6', fileId: 'f6', relativePath: 'scans/deed.pdf', allowCharacterRead: true, allowCharacterWrite: true,
    });

    const result = await handleWriteBlob({ mount_point: 'Lore', path: 'scans/deed.pdf', ...payload } as never, ctx);

    expect(result.success).toBe(true);
    expect(blobs.create).toHaveBeenCalledTimes(1);
  });

  it('honours character_write:false on the file that holds the path', async () => {
    blobs.findByMountPointAndPath.mockResolvedValue({ fileId: 'f7', relativePath: 'scans/deed.pdf' });
    links.findByMountPointAndPath.mockResolvedValue({
      id: 'l7', fileId: 'f7', relativePath: 'scans/deed.pdf', allowCharacterRead: true, allowCharacterWrite: false,
    });

    const result = await handleWriteBlob({ mount_point: 'Lore', path: 'scans/deed.pdf', ...payload } as never, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/read-only to characters/);
    expect(blobs.create).not.toHaveBeenCalled();
    expect(postLibrarianBlobWriteAnnouncement).not.toHaveBeenCalled();
  });

  it('reports a character_read:false file as not found, and says nothing of what it is', async () => {
    links.findByMountPointAndPath.mockResolvedValue({
      id: 'l8', fileId: 'f8', relativePath: 'Notes/private.md', allowCharacterRead: false, allowCharacterWrite: false,
    });
    documents.findByFileId.mockResolvedValue({ id: 'd8', fileId: 'f8' });

    const result = await handleWriteBlob(
      { mount_point: 'Lore', path: 'Notes/private.md', ...payload, mime_type: 'text/markdown' } as never,
      ctx,
    );

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/File not found/);
    expect(result.error).not.toMatch(/document|blob/i);
    expect(blobs.create).not.toHaveBeenCalled();
  });

  it('checks the policy under the path the store reads, however the path is typed', async () => {
    links.findByMountPointAndPath.mockImplementation(async (_mp: string, rel: string) =>
      rel === 'scans/deed.pdf'
        ? { id: 'l9', fileId: 'f9', relativePath: 'scans/deed.pdf', allowCharacterRead: true, allowCharacterWrite: false }
        : null);
    blobs.findByMountPointAndPath.mockImplementation(async (_mp: string, rel: string) =>
      rel === 'scans/deed.pdf' ? { fileId: 'f9', relativePath: 'scans/deed.pdf' } : null);

    const result = await handleWriteBlob({ mount_point: 'Lore', path: './scans//deed.pdf', ...payload } as never, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/read-only to characters/);
    expect(blobs.create).not.toHaveBeenCalled();
  });

  it('refuses a path that holds a document, and tells the caller to pick another', async () => {
    links.findByMountPointAndPath.mockResolvedValue({
      id: 'l10', fileId: 'f10', relativePath: 'Notes/a.md', allowCharacterRead: true, allowCharacterWrite: true,
    });
    documents.findByFileId.mockResolvedValue({ id: 'd10', fileId: 'f10' });

    const result = await handleWriteBlob(
      { mount_point: 'Lore', path: 'Notes/a.md', ...payload, mime_type: 'text/markdown' } as never,
      ctx,
    );

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Notes\/a\.md already holds a document/);
    expect(result.error).toMatch(/Choose another path/);
    expect(blobs.create).not.toHaveBeenCalled();
    expect(postLibrarianBlobWriteAnnouncement).not.toHaveBeenCalled();
  });

  it('refuses a path that holds a file kept outside the blob store', async () => {
    links.findByMountPointAndPath.mockResolvedValue({
      id: 'l11', fileId: 'f11', relativePath: 'scans/on-disk.pdf', allowCharacterRead: true, allowCharacterWrite: true,
    });

    const result = await handleWriteBlob({ mount_point: 'Lore', path: 'scans/on-disk.pdf', ...payload } as never, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already holds a file kept outside the blob store/);
    expect(blobs.create).not.toHaveBeenCalled();
  });

  it('refuses a document path for the operator too: the rule is about the file, not the caller', async () => {
    links.findByMountPointAndPath.mockResolvedValue({ id: 'l12', fileId: 'f12', relativePath: 'Notes/a.md' });
    documents.findByFileId.mockResolvedValue({ id: 'd12', fileId: 'f12' });

    const result = await handleWriteBlob(
      { mount_point: 'Lore', path: 'Notes/a.md', ...payload, mime_type: 'text/markdown' } as never,
      { userId: 'u1', chatId: 'chat-1', operatorOverride: true },
    );

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already holds a document/);
    expect(blobs.create).not.toHaveBeenCalled();
  });
});

describe('doc_open_document', () => {
  it.each(['qtap://general', 'qtap://general/', 'qtap://self'])('refuses %s, which names no file', async (uri) => {
    const result = await handleOpenDocument({ uri }, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/names no file/);
  });
});

describe('doc_close_document', () => {
  const draft = { id: 'cd-1', chatId: 'chat-1', filePath: 'Notes/draft.md', scope: 'project', mountPoint: null };
  const outline = { id: 'cd-2', chatId: 'chat-1', filePath: 'Notes/outline.md', scope: 'project', mountPoint: null };

  let open: Array<typeof draft>;
  let chatDocuments: { findOpenForChat: jest.Mock; closeDocumentById: jest.Mock };
  let chats: { update: jest.Mock };

  beforeEach(() => {
    open = [draft, outline];
    chatDocuments = {
      findOpenForChat: jest.fn(async () => open),
      closeDocumentById: jest.fn(async (_chatId: string, id: string) => {
        open = open.filter((d) => d.id !== id);
        return true;
      }),
    };
    chats = { update: jest.fn().mockResolvedValue({}) };
    jest.mocked(getRepositories).mockReturnValue({
      chatDocuments,
      chats,
      docMountPoints: { findAll: jest.fn().mockResolvedValue([]) },
    } as never);
  });

  it('with two documents open and a path that matches neither, closes nothing and says so', async () => {
    const result = await handleCloseDocument({ path: 'Notes/missing.md' }, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Notes/missing.md');
    expect(chatDocuments.closeDocumentById).not.toHaveBeenCalled();
    // The other documents are still open: the chat stays in Document Mode.
    expect(chats.update).not.toHaveBeenCalled();
  });

  it('names the documents that are open, so the caller can pick one', async () => {
    const result = await handleCloseDocument({ path: 'Notes/missing.md' }, ctx);

    expect(result.error).toContain('Notes/draft.md');
    expect(result.error).toContain('Notes/outline.md');
  });

  it('closes the named document and stays in Document Mode while another is open', async () => {
    const result = await handleCloseDocument({ path: 'Notes/draft.md' }, ctx);

    expect(result.success).toBe(true);
    expect(chatDocuments.closeDocumentById).toHaveBeenCalledWith('chat-1', 'cd-1');
    expect(chats.update).not.toHaveBeenCalled();
  });

  it('returns the chat to normal in the job child, where the close is only buffered', async () => {
    // The child reads a snapshot: after the buffered close the document still
    // reads as open. Counting what is left from a second read kept the chat
    // in Document Mode with nothing open.
    open = [draft];
    chatDocuments.closeDocumentById.mockImplementation(async () => undefined);

    const result = await handleCloseDocument({}, ctx);

    expect(result.success).toBe(true);
    expect(chatDocuments.closeDocumentById).toHaveBeenCalledWith('chat-1', 'cd-1');
    expect(chats.update).toHaveBeenCalledWith('chat-1', { documentMode: 'normal' });
  });

  it('returns the chat to normal when the last open document is closed', async () => {
    open = [draft];

    const result = await handleCloseDocument({}, ctx);

    expect(result.success).toBe(true);
    expect(chatDocuments.closeDocumentById).toHaveBeenCalledWith('chat-1', 'cd-1');
    expect(chats.update).toHaveBeenCalledWith('chat-1', { documentMode: 'normal' });
  });

  it.each([{}, { path: 'Notes/missing.md' }])(
    'with nothing open (%j), reports that and makes sure the chat is in normal mode',
    async (input) => {
      open = [];

      const result = await handleCloseDocument(input, ctx);

      expect(result.success).toBe(true);
      expect(result.result).toEqual({ success: true, message: 'No document was open.' });
      expect(chats.update).toHaveBeenCalledWith('chat-1', { documentMode: 'normal' });
    },
  );
});
