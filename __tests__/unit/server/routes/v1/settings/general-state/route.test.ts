/**
 * Tests for the instance-wide general-state settings route
 * (GET / PUT / DELETE /api/v1/settings/general-state).
 *
 * The auth middleware is stubbed to pass a fake context straight through; the
 * general-state accessor is mocked so no real mount is touched.
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() })) },
}));

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) => handler(req, { user: { id: 'user-1' }, repos: {} }),
}));

jest.mock('@/lib/mount-index/general-state', () => ({
  readGeneralState: jest.fn(),
  readGeneralStateUnreadable: jest.fn(),
  writeGeneralState: jest.fn(),
}));

import { GET, PUT, DELETE } from '@/server/routes/v1/settings/general-state/route';
import { FixedPathOccupiedError } from '@/lib/mount-index/fixed-path-occupied-error';
import { readGeneralState, readGeneralStateUnreadable, writeGeneralState } from '@/lib/mount-index/general-state';

const readGeneralStateMock = readGeneralState as jest.MockedFunction<typeof readGeneralState>;
const writeGeneralStateMock = writeGeneralState as jest.MockedFunction<typeof writeGeneralState>;
const readUnreadableMock = readGeneralStateUnreadable as jest.MockedFunction<typeof readGeneralStateUnreadable>;

function req(body?: unknown, url = 'http://localhost/api/v1/settings/general-state') {
  return { json: async () => body, url: url } as never;
}

beforeEach(() => {
  jest.clearAllMocks();
  writeGeneralStateMock.mockResolvedValue(undefined);
  readUnreadableMock.mockResolvedValue(null);
});

describe('GET', () => {
  it('returns the current general state', async () => {
    readGeneralStateMock.mockResolvedValue({ era: 'roaring' });
    const res = await GET(req());
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.state).toEqual({ era: 'roaring' });
    expect(body.unreadable).toBeNull();
  });

  it('carries an unreadable state.json\'s raw text beside the empty state (#700)', async () => {
    readGeneralStateMock.mockResolvedValue({});
    readUnreadableMock.mockResolvedValue({ raw: '{ era: roaring }', error: 'Unexpected token e' });
    const res = await GET(req());
    const body = await res.json();
    expect(body.state).toEqual({});
    expect(body.unreadable).toEqual({ raw: '{ era: roaring }', error: 'Unexpected token e' });
  });
});

describe('PUT', () => {
  it('validates and writes the new state', async () => {
    const res = await PUT(req({ state: { era: 'gilded' } }));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(writeGeneralStateMock).toHaveBeenCalledWith({ era: 'gilded' });
  });

  it('rejects a malformed body', async () => {
    const res = await PUT(req({ notState: true }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(writeGeneralStateMock).not.toHaveBeenCalled();
  });
});

describe('DELETE', () => {
  it('resets to {} and returns the previous state', async () => {
    readGeneralStateMock.mockResolvedValue({ era: 'roaring' });
    const res = await DELETE(req());
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.previousState).toEqual({ era: 'roaring' });
    expect(writeGeneralStateMock).toHaveBeenCalledWith({});
  });
});

describe('an upload that is not a document at state.json (#1033)', () => {
  it('leaves the refusal of a save and of a reset to the middleware, which answers the 409', async () => {
    const refusal = new FixedPathOccupiedError('general', 'state.json');
    readGeneralStateMock.mockResolvedValue({});
    writeGeneralStateMock.mockRejectedValue(refusal);
    await expect(PUT(req({ state: { era: 'gilded' } }))).rejects.toBe(refusal);
    await expect(DELETE(req())).rejects.toBe(refusal);
  });
});
