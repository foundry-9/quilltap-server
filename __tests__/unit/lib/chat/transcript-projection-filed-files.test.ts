/**
 * @jest-environment node
 *
 * Refactor 4.17, Phase 8 — the files listed beneath a message in the Salon
 * transcript are the stored files filed for that message (subjects of their
 * links, what `files.linkedTo` held), read from the link and its meta, never
 * from a `files` row. Each is listed by its link id with its byte URL; an
 * image carries its hash and link summary; a filed file the message's
 * `attachments` also names is listed once.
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
jest.mock('@/lib/photos/photo-link-summary', () => ({
  getPhotoLinkSummaryBySha256: jest.fn(async (sha: string) => ({ count: 1, linkers: [], sha })),
}));

import { projectChatTranscript } from '@/lib/chat/transcript-projection';

const PICTURE = {
  id: 'link-harbour',
  fileId: 'content-harbour',
  mountPointId: 'mp-uploads',
  relativePath: 'chat/harbour.webp',
  fileName: 'harbour.webp',
  originalFileName: 'harbour.png',
  originalMimeType: 'image/png',
  fileSizeBytes: 4096,
  sha256: 'sha-harbour',
  createdAt: '2026-06-01T00:00:00.000Z',
};

const NOTES = {
  id: 'link-notes',
  fileId: 'content-notes',
  mountPointId: 'mp-uploads',
  relativePath: 'chat/tide-tables.pdf',
  fileName: 'tide-tables.pdf',
  originalFileName: 'tide-tables.pdf',
  originalMimeType: 'application/pdf',
  fileSizeBytes: 2048,
  sha256: 'sha-notes',
  createdAt: '2026-06-01T00:00:00.000Z',
};

const LINKS = [PICTURE, NOTES];

function repos() {
  return {
    roleplayTemplates: { findById: jest.fn() },
    chats: {
      getMessages: jest.fn(async () => [
        {
          type: 'message',
          id: 'msg-1',
          role: 'USER',
          content: 'The harbour, and the tide tables.',
          createdAt: '2026-06-01T00:00:00.000Z',
          // The picture is named here as well as filed for the message.
          attachments: ['link-harbour'],
        },
        {
          type: 'message',
          id: 'msg-2',
          role: 'ASSISTANT',
          content: 'A fine harbour.',
          createdAt: '2026-06-01T00:01:00.000Z',
          attachments: [],
        },
      ]),
    },
    files: {
      findByLinkedTo: jest.fn(async () => []),
      findById: jest.fn(async () => null),
    },
    docMountLinkMeta: {
      findLinksBySubjects: jest.fn(async (ids: string[]) =>
        new Map(ids.includes('msg-1') ? [['msg-1', ['link-harbour', 'link-notes']]] : [])),
      findByLinkIds: jest.fn(async (ids: string[]) =>
        new Map(ids.map((id) => [id, { linkId: id, category: 'IMAGE', source: 'UPLOADED', tags: [] }]))),
    },
    docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn(async () => null) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => LINKS.find((l) => l.id === id) ?? null),
      findByIdsWithContent: jest.fn(async (ids: string[]) => LINKS.filter((l) => ids.includes(l.id))),
      findByFileId: jest.fn(async () => []),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async (fileId: string) =>
        fileId === PICTURE.fileId ? { id: 'blob-harbour', storedMimeType: 'image/webp' } : null),
    },
  };
}

describe('projectChatTranscript — files filed for a message', () => {
  it('lists each filed file once, by link id, from the link and its meta', async () => {
    const r = repos();
    const projected = await projectChatTranscript('chat-1', { id: 'chat-1', participants: [] } as never, r as never);

    const [first, second] = projected.messages;
    expect(first?.attachments).toEqual([
      {
        id: 'link-harbour',
        filename: 'harbour.png',
        filepath: '/api/v1/files/link-harbour',
        mimeType: 'image/webp',
        sha256: 'sha-harbour',
        linkSummary: expect.objectContaining({ count: 1 }),
      },
      {
        id: 'link-notes',
        filename: 'tide-tables.pdf',
        filepath: '/api/v1/files/link-notes',
        mimeType: 'application/pdf',
      },
    ]);
    expect(second?.attachments).toEqual([]);
    // One read of the subjects for the whole transcript; no files row is read.
    expect(r.docMountLinkMeta.findLinksBySubjects).toHaveBeenCalledTimes(1);
    expect(r.docMountLinkMeta.findLinksBySubjects).toHaveBeenCalledWith(['msg-1', 'msg-2']);
    expect(r.files.findByLinkedTo).not.toHaveBeenCalled();
    expect(r.files.findById).not.toHaveBeenCalled();
  });
});
