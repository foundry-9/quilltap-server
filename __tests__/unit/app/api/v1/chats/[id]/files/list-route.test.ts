/**
 * GET /api/v1/chats/[id]/files — the chat's files.
 *
 * Refactor 4.17, Phase 8: the listing reads the stored files filed for the
 * chat (subjects of their links, what `files.linkedTo` held) from the link and
 * its meta, never a `files` row, and lists each by its link id. A filed file
 * that a message also names is listed once; a Librarian attach that is not
 * filed for the chat comes from the message walk.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

const mockCtx: { user: { id: string }; repos: any } = { user: { id: 'user-1' }, repos: null };
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, routeCtx: any) => handler(req, mockCtx, await routeCtx.params),
  dispatchAction: jest.fn(),
}));
jest.mock('@/lib/chat-files', () => ({ uploadChatFile: jest.fn() }));
jest.mock('@/lib/services/librarian-notifications/writer', () => ({ postLibrarianAttachAnnouncement: jest.fn() }));
jest.mock('@/lib/chat/file-attachment-fallback', () => ({ generateImageDescription: jest.fn() }));
jest.mock('@/lib/photos/photo-link-summary', () => ({ getPhotoLinkSummaryBySha256: jest.fn() }));

import { GET } from '@/app/api/v1/chats/[id]/files/route';

const CHAT_ID = 'chat-1';

const UPLOAD = {
  id: 'link-upload',
  fileId: 'content-upload',
  mountPointId: 'mp-uploads',
  relativePath: 'chat/lighthouse.webp',
  fileName: 'lighthouse.webp',
  originalFileName: 'lighthouse.png',
  originalMimeType: 'image/png',
  fileSizeBytes: 4096,
  sha256: 'sha-upload',
  createdAt: '2026-06-02T00:00:00.000Z',
};
const BACKDROP = {
  id: 'link-backdrop',
  fileId: 'content-backdrop',
  mountPointId: 'mp-lantern',
  relativePath: 'generated/harbour.webp',
  fileName: 'harbour.webp',
  originalFileName: 'harbour.webp',
  originalMimeType: 'image/webp',
  fileSizeBytes: 8192,
  sha256: 'sha-backdrop',
  createdAt: '2026-06-03T00:00:00.000Z',
};
const ATTACHED = {
  id: 'link-chart',
  fileId: 'content-chart',
  mountPointId: 'mp-store',
  relativePath: 'charts/coast.webp',
  fileName: 'coast.webp',
  originalFileName: 'coast.webp',
  originalMimeType: 'image/webp',
  fileSizeBytes: 1024,
  sha256: 'sha-chart',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const LINKS = [UPLOAD, BACKDROP, ATTACHED];

const META: Record<string, { linkId: string; source: string; category: string; tags: string[]; createdAt: string }> = {
  'link-upload': { linkId: 'link-upload', source: 'UPLOADED', category: 'IMAGE', tags: [], createdAt: '2026-06-01T00:00:00.000Z' },
  'link-backdrop': { linkId: 'link-backdrop', source: 'GENERATED', category: 'IMAGE', tags: [], createdAt: '2026-06-03T00:00:00.000Z' },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockCtx.repos = {
    chats: {
      findById: jest.fn(async (id: string) => (id === CHAT_ID ? { id: CHAT_ID } : null)),
      getMessages: jest.fn(async () => [
        {
          type: 'message',
          id: 'msg-1',
          role: 'USER',
          content: 'The lighthouse.',
          createdAt: '2026-06-02T00:00:00.000Z',
          // Named here and filed for the chat: listed once.
          attachments: ['link-upload'],
        },
        {
          type: 'message',
          id: 'msg-2',
          role: 'ASSISTANT',
          content: 'The Librarian brings a chart.',
          createdAt: '2026-06-04T00:00:00.000Z',
          attachments: ['link-chart'],
        },
      ]),
    },
    files: {
      findByLinkedTo: jest.fn(async () => []),
      findById: jest.fn(async () => null),
    },
    docMountLinkMeta: {
      findLinksBySubjects: jest.fn(async (ids: string[]) =>
        new Map(ids.includes(CHAT_ID) ? [[CHAT_ID, ['link-upload', 'link-backdrop']]] : [])),
      findByLinkIds: jest.fn(async (ids: string[]) => new Map(ids.filter((id) => META[id]).map((id) => [id, META[id]]))),
    },
    docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn(async () => null) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => LINKS.find((l) => l.id === id) ?? null),
      findByIdsWithContent: jest.fn(async (ids: string[]) => LINKS.filter((l) => ids.includes(l.id))),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async (fileId: string) =>
        fileId === ATTACHED.fileId ? { id: 'blob-chart', storedMimeType: 'image/webp', sizeBytes: 1024, sha256: 'sha-chart' } : null),
    },
    docMountFiles: { findByFileId: jest.fn(async () => null) },
    docMountDocuments: { findByFileId: jest.fn(async () => null) },
  };
});

async function list(chatId = CHAT_ID) {
  const req = { url: `http://localhost/api/v1/chats/${chatId}/files`, nextUrl: new URL(`http://localhost/api/v1/chats/${chatId}/files`) };
  return GET(req as never, { params: Promise.resolve({ id: chatId }) } as never);
}

describe('GET /api/v1/chats/[id]/files', () => {
  it('lists the files filed for the chat by link id, then the attachments the messages add, newest first', async () => {
    const res: any = await list();
    expect(res.status).toBe(200);
    const body = await res.json();
    const files = (body.data ?? body).files;

    expect(files).toEqual([
      {
        id: 'link-chart',
        filename: 'coast.webp',
        filepath: '/api/v1/mount-points/mp-store/blobs/charts/coast.webp',
        mimeType: 'image/webp',
        size: 1024,
        url: '/api/v1/mount-points/mp-store/blobs/charts/coast.webp',
        createdAt: '2026-06-04T00:00:00.000Z',
        type: 'mountFile',
      },
      {
        id: 'link-backdrop',
        filename: 'harbour.webp',
        filepath: '/api/v1/files/link-backdrop',
        mimeType: 'image/webp',
        size: 8192,
        url: '/api/v1/files/link-backdrop',
        createdAt: '2026-06-03T00:00:00.000Z',
        type: 'generatedImage',
      },
      {
        id: 'link-upload',
        filename: 'lighthouse.png',
        filepath: '/api/v1/files/link-upload',
        mimeType: 'image/webp',
        size: 4096,
        url: '/api/v1/files/link-upload',
        createdAt: '2026-06-01T00:00:00.000Z',
        type: 'chatFile',
      },
    ]);
    expect(mockCtx.repos.files.findByLinkedTo).not.toHaveBeenCalled();
  });

  it('404s for a chat that does not exist', async () => {
    const res: any = await list('no-such-chat');
    expect(res.status).toBe(404);
  });
});
