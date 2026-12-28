/**
 * Refactor 4.17, Phase 5 — a message attachment that names nothing (a
 * retired `files.id`, a disk-keyed row, bytes since deleted) is skipped when
 * the turn's context is built, and the message's other attachments still
 * reach the model. Nothing throws.
 *
 * Before Phase 5 a legacy row no store held was loaded from the row itself;
 * that fallback is gone with the resolver's `legacy-row` step, so the row is
 * never read.
 */

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { downloadFile: jest.fn() },
}));

jest.mock('@/lib/mount-index/hidden-from-characters', () => ({
  documentHiddenFromCharacters: jest.fn(async () => false),
}));

import { loadChatFilesForLLM } from '@/lib/chat-files';

const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock;
};
const { fileStorageManager } = jest.requireMock('@/lib/file-storage/manager') as {
  fileStorageManager: { downloadFile: jest.Mock };
};

const DISK_ROW = {
  id: 'disk-file-1',
  storageKey: 'disk-file-1/lighthouse.png',
  category: 'IMAGE',
  mimeType: 'image/png',
  originalFilename: 'lighthouse.png',
  size: 9,
  sha256: 'sha-disk',
};

const NOTES_LINK = {
  id: 'link-notes',
  fileId: 'content-notes',
  mountPointId: 'mp-uploads',
  relativePath: 'notes/harbour-plan.md',
  fileName: 'harbour-plan.md',
  originalFileName: 'harbour-plan.md',
  originalMimeType: 'text/markdown',
  sha256: 'sha-notes',
  createdAt: '2026-06-01T00:00:00.000Z',
};

function repos() {
  return {
    files: { findById: jest.fn(async (id: string) => (id === DISK_ROW.id ? DISK_ROW : null)) },
    docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn(async () => null) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (id === NOTES_LINK.id ? NOTES_LINK : null)),
      findByFileId: jest.fn(async () => []),
    },
    docMountBlobs: { findById: jest.fn(async () => null), findByLinkId: jest.fn(async () => null) },
    docMountDocuments: {
      findByFileId: jest.fn(async (fileId: string) =>
        fileId === NOTES_LINK.fileId ? { fileId, content: '# The harbour plan' } : null),
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('loadChatFilesForLLM — an attachment that names nothing', () => {
  it('skips a legacy row no store holds, without reading the row or its bytes', async () => {
    const r = repos();
    getRepositories.mockReturnValue(r);

    await expect(loadChatFilesForLLM(['disk-file-1'])).resolves.toEqual([]);

    expect(r.files.findById).not.toHaveBeenCalled();
    expect(fileStorageManager.downloadFile).not.toHaveBeenCalled();
  });

  it('still sends the message\'s other attachments', async () => {
    getRepositories.mockReturnValue(repos());

    const attachments = await loadChatFilesForLLM(['gone-file-1', 'link-notes', 'disk-file-1'], { autoResize: false });

    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({ id: 'link-notes', filename: 'harbour-plan.md', mimeType: 'text/markdown' });
    expect(Buffer.from(attachments[0].data as string, 'base64').toString()).toBe('# The harbour plan');
  });
});
