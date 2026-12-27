/**
 * `POST /api/v1/mount-points/[id]?action=delete-folder` over a folder holding
 * a file in use (#889): refused with the same `FILE_HAS_ASSOCIATIONS` answer
 * as every other stored-file delete, and let through with `dissociate`.
 *
 * Guards: server/routes/v1/mount-points/[id]/route.ts (handleDeleteFolder)
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler:
    (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, params: any) =>
      handler(req, { user: { id: 'user-1' }, repos: {} }, await params),
}));

jest.mock('@/lib/api/middleware/actions', () => ({
  withActionDispatch:
    (_spec: unknown, handlers: Record<string, (req: any, ctx: any, params: any) => Promise<any>>) =>
    async (req: any, ctx: any, params: any) =>
      handlers[new URL(req.url).searchParams.get('action') ?? ''](req, ctx, params),
}));

jest.mock('@/lib/mount-index/watcher', () => ({
  detachMountPoint: jest.fn(),
  refreshMountPoint: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/mount-index/folder-ops', () => ({
  deleteFolder: jest.fn(),
  copyFolder: jest.fn(),
  moveFolder: jest.fn(),
}));

import { POST } from '@/server/routes/v1/mount-points/[id]/route';
import { deleteFolder } from '@/lib/mount-index/folder-ops';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { FolderInUseError } from '@/lib/mount-index/folder-in-use-error';

const deleteFolderMock = jest.mocked(deleteFolder);
const params = Promise.resolve({ id: 'store-1' }) as never;
const send = (body: unknown) =>
  POST(
    {
      url: 'http://localhost/api/v1/mount-points/store-1?action=delete-folder',
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as never,
    params,
  );

const ASSOCIATIONS = {
  characters: [{ id: 'char-1', name: 'Ottoline', usage: 'default' as const }],
  messages: [{ chatId: 'chat-1', chatName: 'Tea at the Orangery', messageId: 'msg-1' }],
};

beforeEach(() => deleteFolderMock.mockReset());

it('answers 400 FILE_HAS_ASSOCIATIONS, naming the uses, for a folder holding a file in use', async () => {
  deleteFolderMock.mockRejectedValue(new FolderInUseError('Trip', ASSOCIATIONS));

  const res = await send({ path: 'Trip', recursive: true });

  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ details: { code: 'FILE_HAS_ASSOCIATIONS', associations: ASSOCIATIONS } });
  expect(deleteFolderMock.mock.calls[0][0].dissociate).toBeFalsy();
});

it('passes dissociate through', async () => {
  deleteFolderMock.mockResolvedValue({ mountPointId: 'store-1', path: 'Trip', deletedFiles: 2 });

  const res = await send({ path: 'Trip', recursive: true, dissociate: true });

  expect(res.status).toBe(200);
  expect(deleteFolderMock).toHaveBeenCalledWith({ mountPointId: 'store-1', relativePath: 'Trip', recursive: true, dissociate: true, watchRemoval: expect.any(Function) });
});

it('leaves every other refusal to the shared file-operation answer', async () => {
  deleteFolderMock.mockRejectedValue(new FileOpError('Folder is not empty: Trip.', 'CONFLICT'));

  const res = await send({ path: 'Trip' });

  expect(res.status).toBe(409);
  expect(JSON.stringify(await res.json())).not.toContain('FILE_HAS_ASSOCIATIONS');
});
