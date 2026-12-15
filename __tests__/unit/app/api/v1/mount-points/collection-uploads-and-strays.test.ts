/**
 * `/api/v1/mount-points` (the collection) — what the Files page and the
 * attachment picker rely on since the legacy file browser was retired
 * (refactor 4.12 browser family, phase 5):
 *
 *   - the list marks the Quilltap Uploads store (`isUploadsStore`), so no
 *     client finds it by name;
 *   - `GET ?action=stray-files` surveys files loose in the files directory;
 *   - `POST ?action=settle-stray-files` files or discards them, and a body
 *     that names neither is refused before anything is touched.
 *
 * The real action dispatch runs, so an unknown action is a 400 here too.
 *
 * Guards:
 *   - app/api/v1/mount-points/route.ts
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

// The mock functions are minted inside the factories — a `const` at module
// scope would be read before the hoisted factories run.
jest.mock('@/lib/api/middleware', () => {
  const repos = {
    docMountPoints: { findAll: jest.fn() },
    docMountChunks: { countEmbeddedByMountPointIds: jest.fn() },
  };
  return {
    __repos: repos,
    createContextHandler:
      (handler: (req: any, ctx: any) => Promise<any>) =>
      async (req: any) =>
        handler(req, { user: { id: 'user-1' }, repos }),
  };
});

// The route module reaches these on the way in; none is on a path under test.
jest.mock('@/lib/mount-index/watcher', () => ({ attachMountPoint: jest.fn() }));
jest.mock('@/lib/mount-index/base-path-availability', () => ({ checkBasePathAvailability: jest.fn() }));
jest.mock('@/lib/characters/vault/scaffold', () => ({ scaffoldCharacterMount: jest.fn() }));
jest.mock('@/lib/mount-index/document-search', () => ({ searchDocumentChunks: jest.fn() }));
jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
  EmbeddingDimensionMismatchError: class extends Error {},
  EmbeddingError: class extends Error {},
}));

jest.mock('@/lib/instance-settings', () => ({ getUserUploadsMountPointId: jest.fn() }));
jest.mock('@/lib/files/stray-files', () => ({
  surveyStrayFiles: jest.fn(),
  settleStrayFiles: jest.fn(),
  StrayFilesNotReadyError: class StrayFilesNotReadyError extends Error {},
}));

import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/v1/mount-points/route';
import { getUserUploadsMountPointId } from '@/lib/instance-settings';
import { settleStrayFiles, StrayFilesNotReadyError, surveyStrayFiles } from '@/lib/files/stray-files';

const repos = jest.requireMock('@/lib/api/middleware').__repos as {
  docMountPoints: { findAll: jest.Mock };
  docMountChunks: { countEmbeddedByMountPointIds: jest.Mock };
};
const uploadsIdMock = getUserUploadsMountPointId as jest.Mock;
const surveyMock = surveyStrayFiles as jest.Mock;
const settleMock = settleStrayFiles as jest.Mock;

const SURVEY = { strayCount: 2, duplicateCount: 1, uniqueCount: 1, totalSize: 40, uniqueSize: 30, waitingForStartupFiling: false };

const get = (query = '') => (GET as any)(new NextRequest(`http://localhost/api/v1/mount-points${query}`));
const post = (query: string, body: unknown) =>
  (POST as any)(new NextRequest(`http://localhost/api/v1/mount-points${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));

beforeEach(() => {
  jest.clearAllMocks();
  repos.docMountPoints.findAll.mockResolvedValue([
    { id: 'mp-uploads', name: 'Quilltap Uploads', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'mp-lore', name: 'Lore', createdAt: '2026-02-01T00:00:00.000Z' },
  ]);
  repos.docMountChunks.countEmbeddedByMountPointIds.mockResolvedValue(new Map([['mp-lore', 7]]));
  uploadsIdMock.mockResolvedValue('mp-uploads');
  surveyMock.mockResolvedValue(SURVEY);
  settleMock.mockResolvedValue({ ...SURVEY, mode: 'file', filed: 1, discarded: 1, errors: [] });
});

describe('GET /api/v1/mount-points', () => {
  it('marks the Quilltap Uploads store and no other', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const { mountPoints } = await res.json();
    const byId = Object.fromEntries(mountPoints.map((mp: any) => [mp.id, mp]));
    expect(byId['mp-uploads'].isUploadsStore).toBe(true);
    expect(byId['mp-lore'].isUploadsStore).toBe(false);
    expect(byId['mp-lore'].embeddedChunkCount).toBe(7);
  });

  it('marks nothing when the store was never provisioned', async () => {
    uploadsIdMock.mockResolvedValue(null);
    const { mountPoints } = await (await get()).json();
    expect(mountPoints.every((mp: any) => mp.isUploadsStore === false)).toBe(true);
  });

  it('surveys stray files on ?action=stray-files without listing the stores', async () => {
    const res = await get('?action=stray-files');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SURVEY);
    expect(surveyMock).toHaveBeenCalledWith(expect.anything());
    expect(repos.docMountPoints.findAll).not.toHaveBeenCalled();
  });

  it('refuses an unknown action instead of serving the list', async () => {
    const res = await get('?action=stray-file');
    expect(res.status).toBe(400);
    expect(repos.docMountPoints.findAll).not.toHaveBeenCalled();
  });
});

describe('POST /api/v1/mount-points?action=settle-stray-files', () => {
  it.each(['file', 'discard'] as const)('settles the strays in %s mode', async (mode) => {
    const res = await post('?action=settle-stray-files', { mode });
    expect(res.status).toBe(200);
    expect(settleMock).toHaveBeenCalledWith(expect.anything(), mode);
    expect((await res.json()).filed).toBe(1);
  });

  it('answers 409 with the reason while the start-up filing has not finished', async () => {
    settleMock.mockRejectedValue(Object.assign(new StrayFilesNotReadyError(), { message: 'still filing older files' }));
    const res = await post('?action=settle-stray-files', { mode: 'discard' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('still filing older files');
  });

  it.each([{}, { mode: 'delete' }, { mode: 'file', dryRun: true }])(
    'throws a ZodError for the middleware to turn into a 400: %j',
    async (body) => {
      await expect(post('?action=settle-stray-files', body)).rejects.toHaveProperty('name', 'ZodError');
      expect(settleMock).not.toHaveBeenCalled();
    },
  );
});
