/**
 * POST /api/v1/chats/[id]/files — an upload the composer cancelled (#1026).
 *
 * The bridge aborts `request.signal` when the client goes. A file that arrived
 * whole all the same is not stored, and a body cut short is no server error.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

const mockCtx = {
  user: { id: 'user-1' },
  repos: { chats: { findById: jest.fn(async (id: string) => ({ id, projectId: null })) } },
};
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, routeCtx: any) => handler(req, mockCtx, await routeCtx.params),
  dispatchAction: (_req: any, _contract: any, _actions: any, fallback: () => Promise<any>) => fallback(),
}));
jest.mock('@/lib/chat-files', () => ({ uploadChatFile: jest.fn() }));
jest.mock('@/lib/services/librarian-notifications/writer', () => ({ postLibrarianAttachAnnouncement: jest.fn() }));
jest.mock('@/lib/chat/file-attachment-fallback', () => ({ generateImageDescription: jest.fn() }));
jest.mock('@/lib/photos/photo-link-summary', () => ({ getPhotoLinkSummaryBySha256: jest.fn() }));

import { POST } from '@/server/routes/v1/chats/[id]/files/route';
import { uploadChatFile } from '@/lib/chat-files';
import { RequestBodyParseError } from '@/lib/api/request-body';
import { logger } from '@/lib/logger';

const mockUpload = uploadChatFile as jest.Mock;
const FILE = { name: 'map.png' };

function send(signal: AbortSignal, formData: () => Promise<unknown>) {
  return (POST as any)({ signal, formData }, { params: Promise.resolve({ id: 'chat-1' }) });
}

const form = async () => ({ get: (name: string) => (name === 'file' ? FILE : null) });

beforeEach(() => {
  jest.clearAllMocks();
  mockUpload.mockResolvedValue({ id: 'link-1', filename: 'map.png', filepath: '/f/link-1', mimeType: 'image/png', size: 1 });
});

it('stores a file whose client is still there', async () => {
  const response = await send(new AbortController().signal, form);
  expect(response.status).toBe(200);
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

it('stores nothing when the client went before the file was stored', async () => {
  const controller = new AbortController();
  const response = await send(controller.signal, async () => {
    controller.abort();
    return form();
  });
  expect(response.status).toBe(400);
  expect(mockUpload).not.toHaveBeenCalled();
});

it('does not log a body cut short by the cancel as an error', async () => {
  const controller = new AbortController();
  await send(controller.signal, async () => {
    controller.abort();
    // What the middleware's guard makes of a body it cannot parse.
    throw new RequestBodyParseError('form-data', new Error('Unexpected end of form'));
  });
  expect(mockUpload).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
  expect(logger.debug).toHaveBeenCalledWith(
    '[Chats v1 Files] Upload cancelled by the client',
    expect.objectContaining({ chatId: 'chat-1' }),
  );
});

it('still logs a storage failure as an error when the client has gone meanwhile', async () => {
  const controller = new AbortController();
  const failure = new Error('disk full');
  mockUpload.mockImplementation(async () => {
    controller.abort();
    throw failure;
  });
  const response = await send(controller.signal, form);
  expect(response.status).toBe(500);
  expect(logger.error).toHaveBeenCalledWith(
    '[Chats v1 Files] Error uploading chat file',
    { chatId: 'chat-1' },
    failure,
  );
});
