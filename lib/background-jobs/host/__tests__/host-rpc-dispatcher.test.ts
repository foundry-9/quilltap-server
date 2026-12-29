/**
 * Tests for the host-side host-RPC dispatcher.
 *
 * The forked job child posts `host-rpc` requests for file-storage writes it
 * cannot perform on its readonly connection; the parent runs them here against
 * its RW layer and replies with a `host-rpc-response` envelope. The file-storage
 * manager and both project-less image bridges are globally mocked in
 * jest.setup.ts, so these tests assert the dispatcher routes each method to the
 * right RW entry point and wraps success/failure in the IPC response envelope.
 */

import { dispatchHostRpcUnsafe } from '../host-rpc-dispatcher';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge';
import { writeDocToolBlob } from '@/lib/file-storage/doc-tool-blob-bridge';
import { saveImageToAlbumOnHost } from '../../album-save-bridge';
import { remirrorContextSummaryOnHost, storeFoldedSummaryOnHost } from '@/lib/chat/context-summary';
import { operationsOpenSince } from '@/lib/process/open-operations';
import type { ChildHostRpcRequestMessage } from '../../ipc-types';

// Not among the bridges jest.setup.ts mocks.
jest.mock('@/lib/file-storage/doc-tool-blob-bridge', () => ({ writeDocToolBlob: jest.fn() }));
jest.mock('../../album-save-bridge', () => ({ saveImageToAlbumOnHost: jest.fn() }));
jest.mock('@/lib/chat/context-summary', () => ({
  remirrorContextSummaryOnHost: jest.fn(),
  storeFoldedSummaryOnHost: jest.fn(),
}));

const mockUpload = jest.mocked(fileStorageManager.uploadFile);
const mockVault = jest.mocked(writeCharacterAvatarToVault);
const mockLantern = jest.mocked(writeLanternBackgroundToMountStore);
const mockDocToolBlob = jest.mocked(writeDocToolBlob);

function req(
  method: ChildHostRpcRequestMessage['method'],
  ...args: unknown[]
): Omit<ChildHostRpcRequestMessage, 'claim'> {
  return { type: 'host-rpc', requestId: 'req-1', method, args };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('dispatchHostRpcUnsafe', () => {
  it('is open under the method\'s name while it works, and not after a failure (S13.P29)', async () => {
    const open = () => operationsOpenSince(performance.now());
    let during: string[] = [];
    mockUpload.mockImplementationOnce(async () => { during = open(); throw new Error('disk full'); });

    expect(await dispatchHostRpcUnsafe(req('uploadFile', { filename: 'letter to Odile.png' }))).toMatchObject({ ok: false });

    expect(during).toEqual(['job request: uploadFile']);
    expect(open()).toEqual([]);
  });

  it('routes uploadFile to FileStorageManager.uploadFile', async () => {
    const params = {
      filename: 'a.png',
      content: Buffer.from('x'),
      contentType: 'image/png',
      projectId: 'p1',
    };

    const res = await dispatchHostRpcUnsafe(req('uploadFile', params));

    expect(mockUpload).toHaveBeenCalledWith(params);
    expect(res).toMatchObject({
      type: 'host-rpc-response',
      requestId: 'req-1',
      ok: true,
    });
    expect(res.result).toEqual({ storageKey: 'mock-storage-key' });
  });

  it('routes writeCharacterAvatarToVault to the character-vault bridge', async () => {
    const params = {
      characterId: 'c1',
      kind: 'history',
      filename: 'av.webp',
      content: Buffer.from('x'),
      contentType: 'image/webp',
    };

    const res = await dispatchHostRpcUnsafe(req('writeCharacterAvatarToVault', params));

    expect(mockVault).toHaveBeenCalledWith(params);
    expect(res.ok).toBe(true);
    expect(res.result).toMatchObject({
      linkId: 'mock-link-id',
      storageKey: 'mount-blob:mock-vault-mount:mock-blob-id',
    });
  });

  it('routes writeLanternBackgroundToMountStore to the lantern bridge', async () => {
    const params = {
      filename: 'bg.webp',
      content: Buffer.from('x'),
      contentType: 'image/webp',
      subfolder: 'generated',
    };

    const res = await dispatchHostRpcUnsafe(req('writeLanternBackgroundToMountStore', params));

    expect(mockLantern).toHaveBeenCalledWith(params);
    expect(res.ok).toBe(true);
    expect(res.result).toMatchObject({
      storageKey: 'mount-blob:mock-lantern-mount:mock-blob-id',
    });
  });

  it('routes writeDocToolBlob to the doc tool blob bridge, with the bytes as a Buffer again', async () => {
    const stored = {
      storageKey: 'mount-blob:mp-1:blob-1', mountPointId: 'mp-1', blobId: 'blob-1', linkId: 'link-1',
      relativePath: 'scans/deed.pdf', storedMimeType: 'application/pdf', sizeBytes: 3, sha256: 'sha',
    };
    mockDocToolBlob.mockResolvedValueOnce(stored);
    // Structured clone hands the parent a plain Uint8Array.
    const params = {
      mountPointId: 'mp-1',
      relativePath: 'scans/deed.pdf',
      content: new Uint8Array([1, 2, 3]),
      contentType: 'application/pdf',
      originalFileName: 'deed.pdf',
    };

    const res = await dispatchHostRpcUnsafe(req('writeDocToolBlob', params));

    expect(mockDocToolBlob).toHaveBeenCalledTimes(1);
    const passed = mockDocToolBlob.mock.calls[0][0];
    expect(passed).toMatchObject({ mountPointId: 'mp-1', relativePath: 'scans/deed.pdf', contentType: 'application/pdf' });
    expect(Buffer.isBuffer(passed.content)).toBe(true);
    expect(passed.content.equals(Buffer.from([1, 2, 3]))).toBe(true);
    // No caption was sent, so none is passed: an overwrite keeps the file's own.
    expect(passed.description).toBeUndefined();
    expect(res.ok).toBe(true);
    expect(res.result).toEqual(stored);
  });

  it('routes saveImageToAlbum to the album save, a refusal arriving as a result', async () => {
    const refusal = {
      ok: false as const, code: 'ALREADY_SAVED' as const, message: 'Image already saved',
      existingRelativePath: 'photos/kettle.webp', existingCreatedAt: '2026-03-04T05:06:07.008Z',
    };
    jest.mocked(saveImageToAlbumOnHost).mockResolvedValueOnce(refusal);
    const input = { mountPointId: 'mp-1', fileId: 'link-1', attribution: { name: 'Olive', id: 'c1', role: 'character' } };

    const res = await dispatchHostRpcUnsafe(req('saveImageToAlbum', input));

    expect(saveImageToAlbumOnHost).toHaveBeenCalledWith(input);
    expect(res.ok).toBe(true);
    expect(res.result).toEqual(refusal);
  });

  it('routes storeFoldedSummary to the summary writer, a refusal arriving as a result (#1102)', async () => {
    const refusal = { stored: false as const, reason: 'summary-changed' as const };
    jest.mocked(storeFoldedSummaryOnHost).mockResolvedValueOnce(refusal);
    const fold = {
      chatId: 'chat-1', summary: 'So far.', expectedGeneration: 2, expectedPriorSummary: null,
      summaryAnchorMessageIds: ['m-1'], coveredLinesDigest: 'abc', lastSummaryTurn: 1,
    };

    const res = await dispatchHostRpcUnsafe(req('storeFoldedSummary', fold));

    expect(storeFoldedSummaryOnHost).toHaveBeenCalledWith(fold);
    expect(res).toMatchObject({ ok: true, result: refusal });
  });

  it('routes remirrorContextSummary to the summary module by chat id (#1102)', async () => {
    const copied = { mirrored: true, written: 2, withheld: 1 };
    jest.mocked(remirrorContextSummaryOnHost).mockResolvedValueOnce(copied);

    const res = await dispatchHostRpcUnsafe(req('remirrorContextSummary', 'chat-1'));

    expect(remirrorContextSummaryOnHost).toHaveBeenCalledWith('chat-1');
    expect(res).toMatchObject({ ok: true, result: copied });
  });

  it('returns a failure envelope for an unknown method', async () => {
    const res = await dispatchHostRpcUnsafe(req('bogus' as never));

    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain('Unknown host-rpc method');
    expect(res.requestId).toBe('req-1');
  });

  it('wraps a thrown bridge error in a failure envelope, preserving the requestId', async () => {
    mockVault.mockRejectedValueOnce(new Error('vault exploded'));

    const res = await dispatchHostRpcUnsafe(req('writeCharacterAvatarToVault', {}));

    expect(res.ok).toBe(false);
    expect(res.error?.message).toBe('vault exploded');
    expect(res.error?.stack).toBeDefined();
  });
});
