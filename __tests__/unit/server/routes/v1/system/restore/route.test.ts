/**
 * Tests for the restore dispatcher (`POST /api/v1/system/restore`).
 *
 * The default action runs a full restore, so the one thing that must hold is
 * that an unknown `?action=` is refused rather than falling through to it.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: unknown, ctx: unknown) => Promise<unknown>) =>
    async (req: unknown, ctx: unknown) =>
      handler(req, ctx),
}));

jest.mock('@/lib/backup/restore-service', () => ({
  restore: jest.fn(),
  previewRestore: jest.fn(),
}));

jest.mock('@/lib/backup/temporary-storage', () => ({
  consumeRestoreUpload: jest.fn(),
  findRestoreUpload: jest.fn(),
  receiveRestoreUpload: jest.fn(),
}));

import { POST as routePOST } from '@/server/routes/v1/system/restore/route';
import { restore, previewRestore } from '@/lib/backup/restore-service';
import { consumeRestoreUpload } from '@/lib/backup/temporary-storage';
import { BackupFromNewerVersionError } from '@/lib/backup/newer-version';
import { IncompleteBackupError } from '@/lib/backup/unread-parts';
import { JobsStillRunningError } from '@/lib/background-jobs/suspension';

/** The test mocks `@/lib/api/middleware`, so the exported handler takes the request context after the request. */
const POST = routePOST as unknown as (req: Request, ctx: never) => Promise<Response>;

const CTX = { user: { id: 'user-1' }, repos: {} } as never;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('POST /api/v1/system/restore', () => {
  it('refuses an unknown action with 400 and never touches the restore service', async () => {
    const req = new Request('http://localhost/api/v1/system/restore?action=wipe-everything', {
      method: 'POST',
      body: JSON.stringify({}),
      headers: { 'content-type': 'application/json' },
    });

    const res = (await POST(req, CTX)) as Response;

    expect(res.status).toBe(400);
    expect(restore).not.toHaveBeenCalled();
    expect(previewRestore).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toBe('Unknown action: wipe-everything');
    expect(body.availableActions).toEqual(['upload', 'preview']);
  });
});

describe('a backup that is missing parts (#1001)', () => {
  const UNREAD = [{ kind: 'table', name: 'doc_mount_documents', contents: 'the text of the stored documents' }];
  const send = (body: Record<string, unknown>) =>
    POST(new Request('http://localhost/api/v1/system/restore', {
      method: 'POST',
      body: JSON.stringify({ uploadId: 'upload-1', mode: 'replace', ...body }),
      headers: { 'content-type': 'application/json' },
    }), CTX);

  beforeEach(() => {
    jest.mocked(consumeRestoreUpload).mockImplementation(async (_id, use) => ({ result: await use('/tmp/b.zip') }) as never);
    jest.mocked(restore).mockResolvedValue({ warnings: [] } as never);
  });

  it('answers 409 naming the parts when the restore refuses', async () => {
    jest.mocked(restore).mockRejectedValue(new IncompleteBackupError(UNREAD as never));
    const res = await send({});
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ code: 'BACKUP_INCOMPLETE', details: { unread: UNREAD } });
    expect(body.error).toContain('the text of the stored documents');
    expect(body.error).toContain('nothing has been deleted');
  });

  it('answers 409 when a background task could not be stopped, saying nothing was deleted', async () => {
    jest.mocked(restore).mockRejectedValue(new JobsStillRunningError());
    const res = await send({});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'JOBS_STILL_RUNNING', error: expect.stringContaining('nothing has been deleted') });
  });

  it('answers 409 naming the version when a newer Quilltap made the backup (S15.P3)', async () => {
    jest.mocked(restore).mockRejectedValue(new BackupFromNewerVersionError('99.0.0'));
    const res = await send({ acceptMissingData: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'BACKUP_FROM_NEWER_VERSION',
      details: { newerVersion: '99.0.0', currentVersion: expect.stringMatching(/^\d/) },
      error: expect.stringContaining('nothing has been deleted'),
    });
  });

  it('accepts no loss unless the request says so', async () => {
    await send({});
    expect(jest.mocked(restore).mock.calls[0][1]).toMatchObject({ mode: 'replace', acceptMissingData: false });
    await send({ acceptMissingData: true });
    expect(jest.mocked(restore).mock.calls[1][1]).toMatchObject({ mode: 'replace', acceptMissingData: true });
  });

  it('leaves any other failure to the middleware', async () => {
    jest.mocked(restore).mockRejectedValue(new Error('disk full'));
    await expect(send({})).rejects.toThrow('disk full');
  });
});
