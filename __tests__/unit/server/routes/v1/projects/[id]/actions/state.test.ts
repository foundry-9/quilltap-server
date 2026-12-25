/**
 * Tests for the project get-state action (/api/v1/projects/[id]?action=get-state).
 *
 * A project store's state.json that exists but cannot be used reads as `{}`;
 * the handler must report it as `unreadable`, with its raw text, so the State
 * dialog never offers `{}` to save over the file (#700).
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@/lib/api/middleware', () => ({
  exists: (entity: unknown) => !!entity,
}));

jest.mock('@/lib/projects/project-store/overlay', () => ({
  readProjectStoreUnreadableState: jest.fn(async () => null),
}));

import { handleGetState } from '@/server/routes/v1/projects/[id]/actions/state';
import { readProjectStoreUnreadableState } from '@/lib/projects/project-store/overlay';

function makeCtx(project: Record<string, unknown> | null) {
  return {
    user: { id: 'user-1' },
    repos: { projects: { findById: jest.fn(async () => project) } },
  } as never;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('project handleGetState', () => {
  it('reports an unreadable state.json with its raw text (#700)', async () => {
    (readProjectStoreUnreadableState as jest.Mock).mockResolvedValueOnce({
      raw: '{ chapter: 4, }',
      error: 'Unexpected token c',
    });
    const res = await handleGetState('p1', makeCtx({ id: 'p1', name: 'The Lighthouse Ledger', officialMountPointId: 'm1', state: {} }));
    const body = await res.json();
    expect(readProjectStoreUnreadableState).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p1', officialMountPointId: 'm1' }),
    );
    expect(body.state).toEqual({});
    expect(body.unreadable).toEqual({ raw: '{ chapter: 4, }', error: 'Unexpected token c' });
  });

  it('returns the project state with unreadable null when the file is fine', async () => {
    const res = await handleGetState('p1', makeCtx({ id: 'p1', name: 'The Lighthouse Ledger', state: { chapter: 4 } }));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.state).toEqual({ chapter: 4 });
    expect(body.unreadable).toBeNull();
  });

  it('404s when the project is missing, without checking the store', async () => {
    const res = await handleGetState('p1', makeCtx(null));
    expect(res.status).toBe(404);
    expect(readProjectStoreUnreadableState).not.toHaveBeenCalled();
  });
});
