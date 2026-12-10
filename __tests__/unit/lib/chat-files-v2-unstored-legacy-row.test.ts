/**
 * @jest-environment node
 *
 * Refactor 4.17, Phase 3 — an attachment that names a legacy `files` row no
 * document store holds (bytes under a `files/` key) still reaches the model.
 *
 * The stored-file resolver answers nothing for such a row (no link holds its
 * bytes), so the loader falls back to the row itself, read through the file
 * storage manager and trimmed for transport exactly as before 4.17, until
 * Phase 4's boot step files the row into a store.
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

jest.mock('@/lib/files/llm-image-budget', () => ({
  shrinkImageForLlmTransport: jest.fn(),
}));

import { loadChatFilesForLLM } from '@/lib/chat-files-v2';

const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock;
};
const { fileStorageManager } = jest.requireMock('@/lib/file-storage/manager') as {
  fileStorageManager: { downloadFile: jest.Mock };
};
const { shrinkImageForLlmTransport } = jest.requireMock('@/lib/files/llm-image-budget') as {
  shrinkImageForLlmTransport: jest.Mock;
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

function repos(rows: Array<Record<string, unknown>>) {
  return {
    files: { findById: jest.fn(async (id: string) => rows.find((r) => r.id === id) ?? null) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async () => null),
      findByFileId: jest.fn(async () => []),
    },
    docMountBlobs: { findById: jest.fn(async () => null), findByFileId: jest.fn(async () => null) },
    docMountDocuments: { findByFileId: jest.fn(async () => null) },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('loadChatFilesForLLM — a legacy row no store holds', () => {
  it('reaches the model from the row, with the row id and its byte route', async () => {
    getRepositories.mockReturnValue(repos([DISK_ROW]));
    fileStorageManager.downloadFile.mockResolvedValue(Buffer.from('png-bytes'));

    const [attachment, ...rest] = await loadChatFilesForLLM(['disk-file-1'], { autoResize: false });

    expect(rest).toHaveLength(0);
    expect(fileStorageManager.downloadFile.mock.calls[0][0]).toMatchObject({ id: 'disk-file-1' });
    expect(attachment).toMatchObject({
      id: 'disk-file-1',
      filepath: '/api/v1/files/disk-file-1',
      filename: 'lighthouse.png',
      mimeType: 'image/png',
      size: 9,
    });
    expect(attachment.url).toBeUndefined();
    expect(Buffer.from(attachment.data as string, 'base64').toString()).toBe('png-bytes');
    // autoResize off: the bytes go verbatim.
    expect(shrinkImageForLlmTransport).not.toHaveBeenCalled();
  });

  it('trims the picture for transport, as every image bound for a model is', async () => {
    getRepositories.mockReturnValue(repos([DISK_ROW]));
    fileStorageManager.downloadFile.mockResolvedValue(Buffer.from('png-bytes'));
    shrinkImageForLlmTransport.mockResolvedValue({ wasShrunk: true, buffer: Buffer.from('small'), mimeType: 'image/jpeg' });

    const [attachment] = await loadChatFilesForLLM(['disk-file-1'], { provider: 'ANTHROPIC' as never });

    expect(shrinkImageForLlmTransport).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'ANTHROPIC', mimeType: 'image/png', filename: 'lighthouse.png' }),
    );
    expect(attachment.mimeType).toBe('image/jpeg');
    expect(Buffer.from(attachment.data as string, 'base64').toString()).toBe('small');
  });

  it('never loads an ARCHIVE bundle as an attachment', async () => {
    getRepositories.mockReturnValue(repos([{ ...DISK_ROW, id: 'archive-1', category: 'ARCHIVE', mimeType: 'application/octet-stream' }]));

    const attachments = await loadChatFilesForLLM(['archive-1']);

    expect(attachments).toHaveLength(0);
    expect(fileStorageManager.downloadFile).not.toHaveBeenCalled();
  });

  it('skips a row whose bytes cannot be read', async () => {
    getRepositories.mockReturnValue(repos([DISK_ROW]));
    fileStorageManager.downloadFile.mockRejectedValue(new Error('ENOENT'));

    expect(await loadChatFilesForLLM(['disk-file-1'])).toHaveLength(0);
  });
});
