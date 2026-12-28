/**
 * Tests for the doc tool blob bridge (`doc_write_blob`'s write, #427): the
 * write is `writeStoreBlob` over the byte pipeline with an overwrite and text
 * indexing, a caption is passed only when one was given, and in the job child
 * the whole write goes to the parent over host-RPC.
 *
 * `storeMountFile` is mocked; `writeStoreBlob` above it is real, so what is
 * read here is what the pipeline is asked to do.
 */

jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({
  callHost: jest.fn(),
}));

jest.mock('@/lib/mount-index/store-file', () => ({
  storeMountFile: jest.fn(),
}));

import { writeDocToolBlob } from '@/lib/file-storage/doc-tool-blob-bridge';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import { storeMountFile } from '@/lib/mount-index/store-file';

const mockCallHost = jest.mocked(callHost);
const mockStore = jest.mocked(storeMountFile);

const ORIGINAL_ENV = process.env.QUILLTAP_JOB_CHILD;

const input = {
  mountPointId: 'mp-1',
  relativePath: 'scans/deed.pdf',
  content: Buffer.from('%PDF-bytes'),
  contentType: 'application/pdf',
  originalFileName: 'Deed of Sale.pdf',
  pendingInTurn: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.QUILLTAP_JOB_CHILD;
  mockStore.mockImplementation(async (args) => ({
    mountPointId: args.mountPointId,
    relativePath: args.relativePath,
    kind: 'blob',
    fileType: 'pdf',
    sha256: 'sha-stored',
    converted: false,
    sizeBytes: args.data.length,
    storedMimeType: args.originalMimeType ?? 'application/octet-stream',
    mtime: 0,
    fileId: 'file-1',
    linkId: 'link-1',
    blobId: 'blob-1',
  }));
});

afterAll(() => {
  if (ORIGINAL_ENV === undefined) delete process.env.QUILLTAP_JOB_CHILD;
  else process.env.QUILLTAP_JOB_CHILD = ORIGINAL_ENV;
});

describe('writeDocToolBlob', () => {
  it('overwrites through the byte pipeline with text extraction and embedding on', async () => {
    const stored = await writeDocToolBlob(input);

    expect(mockStore).toHaveBeenCalledTimes(1);
    expect(mockStore).toHaveBeenCalledWith(expect.objectContaining({
      mountPointId: 'mp-1',
      relativePath: 'scans/deed.pdf',
      data: input.content,
      originalMimeType: 'application/pdf',
      originalFileName: 'Deed of Sale.pdf',
      collisionStrategy: 'overwrite',
      extractText: true,
      enqueueEmbedding: true,
      transcodeImages: true,
      assetStorage: 'database',
    }));
    expect(stored).toEqual(expect.objectContaining({
      storageKey: 'mount-blob:mp-1:blob-1',
      linkId: 'link-1',
      relativePath: 'scans/deed.pdf',
      sha256: 'sha-stored',
    }));
  });

  it('passes no caption when none was given, so an overwritten file keeps its own', async () => {
    await writeDocToolBlob(input);

    const sent = mockStore.mock.calls[0][0];
    expect('description' in sent ? sent.description : undefined).toBeUndefined();
  });

  it('passes a caption that was given, an empty one included', async () => {
    await writeDocToolBlob({ ...input, description: 'The deed, scanned' });
    await writeDocToolBlob({ ...input, description: '' });

    expect(mockStore.mock.calls[0][0].description).toBe('The deed, scanned');
    expect(mockStore.mock.calls[1][0].description).toBe('');
  });

  it('answers with the path the pipeline stored, which may not be the one asked for', async () => {
    mockStore.mockResolvedValueOnce({
      mountPointId: 'mp-1', relativePath: 'images/map.webp', kind: 'blob', fileType: 'blob',
      sha256: 'sha-webp', converted: true, sizeBytes: 7, storedMimeType: 'image/webp', mtime: 0,
      fileId: 'f', linkId: 'l', blobId: 'b',
    });

    const stored = await writeDocToolBlob({ ...input, relativePath: 'images/map.png', contentType: 'image/png' });

    expect(stored.relativePath).toBe('images/map.webp');
    expect(stored.storedMimeType).toBe('image/webp');
    expect(stored.sizeBytes).toBe(7);
  });

  describe('in the job child', () => {
    it('routes the whole write to the parent and returns its result, storing nothing itself', async () => {
      process.env.QUILLTAP_JOB_CHILD = '1';
      const parentResult = {
        storageKey: 'mount-blob:mp-1:real-blob', mountPointId: 'mp-1', blobId: 'real-blob', linkId: 'real-link',
        relativePath: 'scans/deed.pdf', storedMimeType: 'application/pdf', sizeBytes: 10, sha256: 'real-sha',
      };
      mockCallHost.mockResolvedValueOnce(parentResult);

      const stored = await writeDocToolBlob(input);

      expect(mockCallHost).toHaveBeenCalledTimes(1);
      expect(mockCallHost).toHaveBeenCalledWith('writeDocToolBlob', input);
      expect(stored).toBe(parentResult);
      expect(mockStore).not.toHaveBeenCalled();
    });

    it('lets the parent\'s refusal reach the caller', async () => {
      process.env.QUILLTAP_JOB_CHILD = '1';
      mockCallHost.mockRejectedValueOnce(new Error('Mount point not found: mp-1'));

      await expect(writeDocToolBlob(input)).rejects.toThrow('Mount point not found: mp-1');
      expect(mockStore).not.toHaveBeenCalled();
    });
  });

  it('does not use host-RPC outside the job child', async () => {
    await writeDocToolBlob(input);

    expect(mockCallHost).not.toHaveBeenCalled();
  });
});
