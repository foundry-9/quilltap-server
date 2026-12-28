/**
 * The General State editor never opens empty over a state it could not read,
 * and a reset does not say that nothing was there (refactor 5.1, S1.P5).
 *
 * `lib/mount-index/general-state.ts` and the settings reader are real. A
 * failure is made where it happens in life: the query for the store's id
 * throws, or the documents repository's does, which answers its fallback
 * outside the strict scope.
 */

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: unknown, ctx: unknown) => Promise<Response>) =>
    async (req: unknown) => handler(req, { user: { id: 'user-1' }, repos: {} }),
}));
jest.mock('@/lib/mount-index/database-store', () => ({
  ...jest.requireActual('@/lib/mount-index/database-store'),
  writeDatabaseDocument: jest.fn(),
}));

import { DELETE, GET } from '@/server/routes/v1/settings/general-state/route';
import { rawQuery } from '@/lib/database/manager';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { sqliteError } from '../../../../../../helpers/sqlite-fault';

const req = { url: 'http://localhost/api/v1/settings/general-state' } as never;
/** The file's text, or null for no file. */
let content: string | null;
/** Which reads fail, by number from 1. */
let failingIdReads: number[];
let failingFileReads: number[];

beforeEach(() => {
  jest.clearAllMocks();
  content = '{"era":"gilded"}';
  failingIdReads = [];
  failingFileReads = [];
  let idReads = 0;
  let fileReads = 0;
  jest.mocked(rawQuery).mockImplementation((async () => {
    if (failingIdReads.includes(++idReads)) throw sqliteError('SQLITE_BUSY');
    return [{ value: 'mount-general' }];
  }) as never);
  jest.mocked(getRepositories).mockReturnValue({
    docMountDocuments: {
      findByMountPointAndPath: async () => {
        if (failingFileReads.includes(++fileReads)) {
          if (strictRepositoryFailuresActive()) throw sqliteError('SQLITE_IOERR_READ');
          return null;
        }
        return content === null ? null : { id: 'doc-1', content, lastModified: '2026-11-01T00:00:00.000Z' };
      },
    },
    docMountFileLinks: { findByMountPointAndPath: async () => ({ id: 'link-1' }) },
  } as never);
});

describe('GET', () => {
  it.each([
    ['the first read of the store id', [1], []],
    ['every read of the store id', [1, 2], []],
    ['the first read of the file', [], [1]],
    ['every read of the file', [], [1, 2]],
  ])('answers an error when %s fails', async (_what, ids, files) => {
    failingIdReads = ids;
    failingFileReads = files;
    const res = await GET(req);
    expect(await res.json()).not.toHaveProperty('state');
    expect(res.status).toBe(500);
  });

  it('answers the state, and an empty one when there is no file', async () => {
    expect(await (await GET(req)).json()).toMatchObject({ state: { era: 'gilded' }, unreadable: null });
    content = null;
    expect(await (await GET(req)).json()).toMatchObject({ state: {}, unreadable: null });
  });

  it('answers the raw text of a file with a typing error', async () => {
    content = '{ era: "gilded" }';
    expect(await (await GET(req)).json()).toMatchObject({ state: {}, unreadable: { raw: content } });
  });
});

describe('DELETE', () => {
  it('resets nothing when what is there cannot be read', async () => {
    failingFileReads = [1];
    const res = await DELETE(req);
    expect(res.status).toBe(500);
    expect(writeDatabaseDocument).not.toHaveBeenCalled();
  });

  it('still empties a file with a typing error, which is one way to mend it', async () => {
    content = '{ era: "gilded" }';
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    expect(writeDatabaseDocument).toHaveBeenCalledWith('mount-general', 'state.json', '{}');
  });
});
