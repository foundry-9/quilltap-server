/**
 * @jest-environment node
 *
 * Refactor 4.17, Phase 5 — a message whose `attachments` name nothing (a
 * retired `files.id`, a row whose bytes are gone) still renders in the Salon
 * transcript: the unresolved id is left out, and the message's other
 * attachments are listed. The projection never reads the id as a `files` row.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn(async () => ({})) }));
jest.mock('@/lib/services/markdown-renderer.service', () => ({
  renderMarkdownToHtml: jest.fn(async (text: string) => `<p>${text}</p>`),
  canPreRenderMessage: jest.fn(() => false),
}));
jest.mock('@/lib/services/chat-enrichment.service', () => ({ getCharacterDetail: jest.fn(async () => null) }));
jest.mock('@/lib/photos/photo-link-summary', () => ({ getPhotoLinkSummaryBySha256: jest.fn(async () => undefined) }));

import { projectChatTranscript } from '@/lib/chat/transcript-projection';

const LINK = {
  id: 'link-lighthouse',
  fileId: 'content-lighthouse',
  mountPointId: 'mp-uploads',
  relativePath: 'chat/lighthouse.webp',
  fileName: 'lighthouse.webp',
  originalFileName: 'lighthouse.png',
  originalMimeType: 'image/png',
  sha256: 'sha-lighthouse',
  createdAt: '2026-06-01T00:00:00.000Z',
};

function repos() {
  return {
    roleplayTemplates: { findById: jest.fn() },
    chats: {
      getMessages: jest.fn(async () => [
        {
          type: 'message',
          id: 'msg-1',
          role: 'USER',
          content: 'Here are the plans for the harbour.',
          createdAt: '2026-06-01T00:00:00.000Z',
          // A retired files.id, a row whose bytes are gone, and one stored file.
          attachments: ['retired-file-1', 'gone-file-2', 'link-lighthouse'],
        },
      ]),
    },
    files: {
      findById: jest.fn(async () => ({ id: 'retired-file-1', storageKey: 'mount-blob:mp-uploads:blob-x' })),
    },
    // Nothing is filed for the message (no subject links).
    docMountLinkMeta: {
      findLinksBySubjects: jest.fn(async () => new Map()),
      findByLinkIds: jest.fn(async () => new Map()),
    },
    docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn(async () => 'link-lighthouse') },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (id === LINK.id ? LINK : null)),
      findByIdsWithContent: jest.fn(async () => []),
      findByFileId: jest.fn(async () => []),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async (fileId: string) =>
        fileId === LINK.fileId ? { id: 'blob-lighthouse', storedMimeType: 'image/webp' } : null),
    },
  };
}

describe('projectChatTranscript — attachments that name nothing', () => {
  it('renders the message with only the attachments that resolve, and never reads a files row by id', async () => {
    const r = repos();
    const projected = await projectChatTranscript('chat-1', { id: 'chat-1', participants: [] } as never, r as never);

    expect(projected.messages).toHaveLength(1);
    const [message] = projected.messages;
    expect(message?.content).toBe('Here are the plans for the harbour.');
    expect(message?.attachments).toEqual([
      expect.objectContaining({
        id: 'link-lighthouse',
        filepath: '/api/v1/mount-points/mp-uploads/blobs/chat/lighthouse.webp',
        mimeType: 'image/webp',
      }),
    ]);
    expect(r.files.findById).not.toHaveBeenCalled();
    // A stored reference is not text: no alias is read for it.
    expect(r.docMountLinkAliases.findLinkIdByLegacyFileId).not.toHaveBeenCalled();
  });
});
