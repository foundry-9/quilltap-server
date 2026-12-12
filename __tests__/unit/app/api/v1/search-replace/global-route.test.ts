/**
 * @jest-environment node
 *
 * The global Search & Replace actions on `/api/v1/search-replace`: a body is
 * strict (the middleware answers a thrown ZodError with a 400, so a bad body
 * must throw one and never reach the engine), a second replace while one is
 * running is a 409, and the progress channel wants a real id.
 *
 * The auth middleware and the action dispatch are stubbed; the engine is
 * replaced.
 */

import { ZodError } from 'zod';
import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/v1/search-replace/route';
import { executeGlobalReplace, previewGlobalReplace } from '@/lib/search-replace/global/engine';

jest.mock('@/lib/logger', () => {
  const make = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => make()),
  });
  return { logger: make() };
});
jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: unknown, ctx: unknown) => Promise<unknown>) =>
    async (req: unknown) =>
      handler(req, { user: { id: 'user-1' }, repos: {} }),
}));
jest.mock('@/lib/api/middleware/actions', () => ({
  withCollectionActionDispatch:
    (_spec: unknown, handlers: Record<string, (req: unknown, ctx: unknown) => Promise<unknown>>, fallback: (req: unknown, ctx: unknown) => Promise<unknown>) =>
    async (req: { url: string }, ctx: unknown) => {
      const action = new URL(req.url).searchParams.get('action');
      return action && handlers[action] ? handlers[action](req, ctx) : fallback(req, ctx);
    },
}));
jest.mock('@/lib/search-replace/search-replace-service', () => ({
  executeSearchReplace: jest.fn(),
  getSearchReplacePreview: jest.fn(),
}));
jest.mock('@/lib/search-replace/global/engine', () => {
  class MockReplaceInProgressError extends Error {}
  return {
    executeGlobalReplace: jest.fn(),
    previewGlobalReplace: jest.fn(),
    ReplaceInProgressError: MockReplaceInProgressError,
  };
});
jest.mock('@/lib/progress/operation-progress-sse', () => ({
  operationProgressSseResponse: jest.fn(() => new Response('stream', { status: 200 })),
}));

const { ReplaceInProgressError } = jest.requireMock('@/lib/search-replace/global/engine') as {
  ReplaceInProgressError: new (message?: string) => Error;
};
const { operationProgressSseResponse } = jest.requireMock('@/lib/progress/operation-progress-sse') as {
  operationProgressSseResponse: jest.Mock;
};

const valid = {
  searchText: 'Old Town',
  replaceText: 'New Town',
  caseSensitive: true,
  wholeWord: true,
  targets: ['messages', 'memories'],
};

function post(action: string, body: unknown) {
  return POST(
    new NextRequest(`http://localhost:3000/api/v1/search-replace?action=${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    undefined as never,
  ) as Promise<Response>;
}

beforeEach(() => jest.clearAllMocks());

describe('POST ?action=global-preview', () => {
  it('hands a valid body to the engine and returns what it found', async () => {
    jest.mocked(previewGlobalReplace).mockResolvedValue({ targets: [], totalRecords: 0, totalOccurrences: 0 });

    const res = await post('global-preview', valid);

    expect(res.status).toBe(200);
    expect(previewGlobalReplace).toHaveBeenCalledWith(valid, 'user-1');
    expect(await res.json()).toEqual({ targets: [], totalRecords: 0, totalOccurrences: 0 });
  });

  it.each([
    ['a search for nothing but spaces', { ...valid, searchText: '   ' }],
    ['a replacement equal to the search text', { ...valid, replaceText: 'Old Town' }],
    ['a class that does not exist', { ...valid, targets: ['llm-logs'] }],
    ['no classes at all', { ...valid, targets: [] }],
    ['a field nobody asked for', { ...valid, scope: 'everything' }],
    ['a missing option', { searchText: 'a', replaceText: 'b', caseSensitive: true, targets: ['messages'] }],
  ])('refuses %s before the engine sees it', async (_name, body) => {
    await expect(post('global-preview', body)).rejects.toBeInstanceOf(ZodError);
    expect(previewGlobalReplace).not.toHaveBeenCalled();
  });
});

describe('POST ?action=global-execute', () => {
  it('runs the replace with the progress id it was given', async () => {
    const progressId = '00000000-0000-4000-8000-00000000abcd';
    jest.mocked(executeGlobalReplace).mockResolvedValue({
      targets: [], totalRecordsChanged: 0, totalOccurrences: 0, totalErrors: 0, durationMs: 1,
    });

    const res = await post('global-execute', { ...valid, progressId });

    expect(res.status).toBe(200);
    expect(executeGlobalReplace).toHaveBeenCalledWith({ ...valid, progressId }, 'user-1');
  });

  it('answers 409 when a replace is already running', async () => {
    jest.mocked(executeGlobalReplace).mockRejectedValue(new ReplaceInProgressError('A search and replace is already running.'));

    const res = await post('global-execute', valid);

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('A search and replace is already running.');
  });

  it('refuses a bad body before anything is rewritten', async () => {
    await expect(post('global-execute', { ...valid, progressId: 'not-a-uuid' })).rejects.toBeInstanceOf(ZodError);
    expect(executeGlobalReplace).not.toHaveBeenCalled();
  });

  it('lets any other failure through to the middleware', async () => {
    jest.mocked(executeGlobalReplace).mockRejectedValue(new Error('database closed'));
    await expect(post('global-execute', valid)).rejects.toThrow('database closed');
  });
});

describe('GET ?action=global-progress', () => {
  const get = (query: string) =>
    GET(new NextRequest(`http://localhost:3000/api/v1/search-replace?${query}`), undefined as never) as Promise<Response>;

  it('attaches a reader for a real id', async () => {
    const res = await get('action=global-progress&id=00000000-0000-4000-8000-00000000abcd');
    expect(res.status).toBe(200);
    expect(operationProgressSseResponse.mock.calls[0][0]).toBe('00000000-0000-4000-8000-00000000abcd');
  });

  it('refuses a missing or malformed id', async () => {
    expect((await get('action=global-progress')).status).toBe(400);
    expect((await get('action=global-progress&id=nope')).status).toBe(400);
    expect(operationProgressSseResponse).not.toHaveBeenCalled();
  });

  it('needs an action', async () => {
    expect((await get('id=00000000-0000-4000-8000-00000000abcd')).status).toBe(400);
  });
});
