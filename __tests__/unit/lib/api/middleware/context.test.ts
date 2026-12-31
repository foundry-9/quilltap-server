/**
 * Unit Tests for API Context Middleware
 * Tests lib/api/middleware/context.ts
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { RequestContext } from '@/lib/api/middleware/context';

// Mock dependencies before importing
jest.mock('@/lib/auth/session');
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  mock.child = jest.fn(() => mock);
  return { logger: mock };
});
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: jest.fn().mockReturnValue(true),
    waitForReady: jest.fn().mockResolvedValue(true),
    getPhase: jest.fn().mockReturnValue('ready'),
    isPepperResolved: jest.fn().mockReturnValue(true),
    getPepperState: jest.fn().mockReturnValue('resolved'),
    isLockedMode: jest.fn().mockReturnValue(false),
    getStartupStop: jest.fn().mockReturnValue(null),
  },
}));

const {
  createContextHandler,
  createContextParamsHandler,
  createContextFreeHandler,
  exists,
} = require('@/lib/api/middleware/context');

const { getServerSession } = require('@/lib/auth/session');
const { getRepositoriesSafe } = require('@/lib/repositories/factory');

const { startupState } = require('@/lib/startup/startup-state');

const mockGetServerSession = jest.mocked(getServerSession);
const mockGetRepositoriesSafe = jest.mocked(getRepositoriesSafe);

describe('API Context Middleware', () => {
  let mockRepos: any;
  let mockUser: any;
  let mockSession: any;

  beforeEach(() => {
    jest.clearAllMocks();

    mockUser = {
      id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      email: 'user@localhost.localdomain',
      username: 'localUser',
    };

    mockSession = {
      user: {
        id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
        email: 'user@localhost.localdomain',
      },
    };

    mockRepos = {
      users: {
        findById: jest.fn().mockResolvedValue(mockUser),
      },
      characters: {
        findById: jest.fn(),
      },
    };

    mockGetServerSession.mockResolvedValue(mockSession);
    mockGetRepositoriesSafe.mockResolvedValue(mockRepos);
  });

  describe('the request context', () => {
    it('should call handler with request context', async () => {
      const handler = jest.fn().mockResolvedValue(Response.json({ success: true }));
      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));

      expect(mockGetServerSession).toHaveBeenCalled();
      expect(mockGetRepositoriesSafe).toHaveBeenCalled();
      expect(mockRepos.users.findById).toHaveBeenCalledWith('ffffffff-ffff-ffff-ffff-ffffffffffff');
      expect(handler).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          user: mockUser,
          repos: mockRepos,
          session: mockSession,
        })
      );

      const body = await response.json();
      expect(body).toEqual({ success: true });
    });

    it('should return 500 when session fails', async () => {
      mockGetServerSession.mockResolvedValue(null);
      const handler = jest.fn();

      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));

      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({ error: 'Internal server error' });
      expect(handler).not.toHaveBeenCalled();
    });

    it('should return 500 when session missing user ID', async () => {
      mockGetServerSession.mockResolvedValue({ user: {} });
      const handler = jest.fn();

      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));

      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({ error: 'Internal server error' });
      expect(handler).not.toHaveBeenCalled();
    });

    it('should return 500 when user not found in database', async () => {
      mockRepos.users.findById.mockResolvedValue(null);
      const handler = jest.fn();

      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));

      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({ error: 'User not found' });
      expect(handler).not.toHaveBeenCalled();
    });

    it('should answer 500 when the handler throws', async () => {
      const handler = jest.fn().mockRejectedValue(new Error('Handler error'));

      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));
      expect(response.status).toBe(500);
    });

    describe('a read that failed, and a row that is damaged', () => {
      const { databaseUnavailableError, invalidRowError, readError } = require('../../../../helpers/sqlite-fault');
      const answerTo = async (error: unknown) => {
        const handler = jest.fn<any>().mockRejectedValue(error);
        const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));
        return { status: response.status, body: await response.json() };
      };

      it.each([
        ['a failed read', readError('chats')],
        ['a database that is not open', databaseUnavailableError()],
      ])('answers 503 READ_FAILED for %s, without the driver\'s words', async (_what, error) => {
        const { status, body } = await answerTo(error);
        expect(status).toBe(503);
        expect(body).toEqual({ error: expect.stringContaining('try again'), code: 'READ_FAILED' });
        expect(body.error).not.toMatch(/locked|initialized|chats/);
      });

      it('answers 500 INVALID_ROW for a damaged row, with its table and id and nothing it holds', async () => {
        const { status, body } = await answerTo(invalidRowError('chats', 'chat-1', ['title: Too small']));
        expect(status).toBe(500);
        expect(body).toEqual({ error: expect.any(String), code: 'INVALID_ROW', details: { table: 'chats', id: 'chat-1' } });
      });

      // The real repository over a row whose config is not an object, reached by
      // a request that is itself correct (L090).
      it('blames the stored row, and not the request, when a handler reaches a damaged one', async () => {
        const { getDatabaseAsync } = require('@/lib/database/manager');
        const { PluginConfigRepository } = require('@/lib/database/repositories/plugin-config.repository');
        const { logger } = require('@/lib/logger');
        const damaged = {
          id: '11111111-1111-4111-8111-111111111111',
          pluginName: 'qtap-plugin-alpha',
          config: 'a private setting',
          createdAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-12-10T00:00:00.000Z',
        };
        jest.mocked(getDatabaseAsync).mockResolvedValue({
          getCollection: () => ({ findOne: async () => damaged, find: async () => [damaged] }),
        } as never);

        const save = createContextHandler(async () =>
          Response.json(await new PluginConfigRepository().upsertForPlugin('qtap-plugin-alpha', { endpoint: 'x' })));
        const response = await save(new Request('http://localhost/api/v1/plugins/qtap-plugin-alpha'));

        const body = await response.json();
        expect({ status: response.status, code: body.code, details: body.details }).toEqual({
          status: 500,
          code: 'INVALID_ROW',
          details: { table: 'plugin_configs', id: damaged.id },
        });
        expect(JSON.stringify(body)).not.toContain('a private setting');
        expect(logger.error).toHaveBeenCalledWith(
          expect.stringContaining('/api/v1/plugins/qtap-plugin-alpha'),
          expect.objectContaining({ table: 'plugin_configs', id: damaged.id }),
        );
      });

      it('keeps the 503 of a character without a vault', async () => {
        const { CharacterVaultUnavailableError } = require('@/lib/characters/vault/layout');
        const { status, body } = await answerTo(new CharacterVaultUnavailableError('char-1', null));
        expect(status).toBe(503);
        expect(body).toEqual({ error: 'Character vault unavailable', characterId: 'char-1' });
      });

      // The users repository still answers null for a failed read, so this is not
      // yet a 503: S1.P27 of refactor-5-1-strict-reads.md makes it one.
      it('still answers a general 500 when it is the user\'s row that cannot be read', async () => {
        const { useFakeRepositories } = require('../../../../helpers/fake-repositories');
        useFakeRepositories().failReads('users', 'findById');
        const handler = jest.fn();
        const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: 'User not found' });
        expect(handler).not.toHaveBeenCalled();
      });
    });

    it('answers 409, naming the file, when an upload holds a fixed path (#1033)', async () => {
      const { FixedPathOccupiedError } = require('@/lib/mount-index/fixed-path-occupied-error');
      const handler = jest.fn().mockRejectedValue(new FixedPathOccupiedError('store-1', 'Wardrobe/instructions.md'));

      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body.code).toBe('FIXED_PATH_OCCUPIED');
      expect(body.error).toContain('Wardrobe/instructions.md');
      expect(body.error).toContain('Scriptorium');
    });

    it('answers 409 with the sentence, when something else has a path of a store (L161)', async () => {
      const { DatabaseStoreError } = require('@/lib/mount-index/database-store-error');
      const refuse = (error: Error) => createContextHandler(jest.fn().mockRejectedValue(error))(new Request('http://localhost/api/v1/things'));

      const response = await refuse(new DatabaseStoreError('"Lore" is a file, so nothing can be put inside it.', 'PATH_TAKEN', 'below-file'));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: '"Lore" is a file, so nothing can be put inside it.', code: 'PATH_TAKEN' });
      // A create-only write that let the code out has a fault of its own (S5.P8).
      expect((await refuse(new DatabaseStoreError('Something is already there', 'PATH_TAKEN'))).status).toBe(500);
    });
  });

  describe('unresolved database key', () => {
    it('answers 423 at once while locked, without waiting for readiness', async () => {
      startupState.isPepperResolved.mockReturnValueOnce(false);
      startupState.getPepperState.mockReturnValueOnce('needs-passphrase');
      startupState.isReady.mockReturnValueOnce(false);
      const handler = jest.fn();

      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));

      expect(response.status).toBe(423);
      expect(await response.json()).toEqual({
        error: 'Locked',
        unlockUrl: '/unlock',
        pepperState: 'needs-passphrase',
      });
      expect(startupState.waitForReady).not.toHaveBeenCalled();
      expect(mockGetServerSession).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
    });

    it('answers 503 at once when first-run setup is still needed', async () => {
      startupState.isPepperResolved.mockReturnValueOnce(false);
      startupState.getPepperState.mockReturnValueOnce('needs-setup');
      startupState.isReady.mockReturnValueOnce(false);
      const handler = jest.fn();

      const response = await createContextHandler(handler)(new Request('http://localhost/api/v1/things'));

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: 'Setup required',
        setupUrl: '/setup',
        pepperState: 'needs-setup',
      });
      expect(startupState.waitForReady).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('the request context, with route params', () => {
    it('should call handler with params and request context', async () => {
      const request = new Request('https://example.com/api/characters/char-1');
      const params = { id: 'char-1' };
      const handler = jest.fn().mockResolvedValue(Response.json({ id: 'char-1' }));

      const response = await createContextParamsHandler(handler)(request, { params: Promise.resolve(params) });

      expect(handler).toHaveBeenCalledWith(
        request,
        expect.objectContaining({
          user: mockUser,
          repos: mockRepos,
          session: mockSession,
        }),
        params
      );

      const body = await response.json();
      expect(body).toEqual({ id: 'char-1' });
    });

    it('should return 500 when session fails with params', async () => {
      mockGetServerSession.mockResolvedValue(null);
      const request = new Request('https://example.com/api/test');
      const params = { id: 'test-1' };
      const handler = jest.fn();

      const response = await createContextParamsHandler(handler)(request, { params: Promise.resolve(params) });

      expect(response.status).toBe(500);
      expect(handler).not.toHaveBeenCalled();
    });

    it('should return 500 when user not found with params', async () => {
      mockRepos.users.findById.mockResolvedValue(null);
      const request = new Request('https://example.com/api/test');
      const params = { id: 'test-1' };
      const handler = jest.fn();

      const response = await createContextParamsHandler(handler)(request, { params: Promise.resolve(params) });

      expect(response.status).toBe(500);
      expect(handler).not.toHaveBeenCalled();
    });

    it('should handle multiple params', async () => {
      const request = new Request('https://example.com/api/test');
      const params = { id: 'char-1', action: 'favorite' };
      const handler = jest.fn().mockResolvedValue(Response.json({ ok: true }));

      await createContextParamsHandler(handler)(request, { params: Promise.resolve(params) });

      expect(handler).toHaveBeenCalledWith(
        request,
        expect.anything(),
        params
      );
    });
  });

  describe('createContextHandler', () => {
    it('should create handler that provides context and calls inner handler', async () => {
      const innerHandler = jest.fn().mockResolvedValue(
        Response.json({ data: 'test' })
      );
      const handler = createContextHandler(innerHandler);
      const request = new Request('https://example.com/api/test');

      const response = await handler(request);

      expect(mockGetServerSession).toHaveBeenCalled();
      expect(mockRepos.users.findById).toHaveBeenCalledWith('ffffffff-ffff-ffff-ffff-ffffffffffff');
      expect(innerHandler).toHaveBeenCalledWith(
        request,
        expect.objectContaining({
          user: mockUser,
          repos: mockRepos,
          session: mockSession,
        })
      );

      const body = await response.json();
      expect(body).toEqual({ data: 'test' });
    });

    it('should return 500 when session fails', async () => {
      mockGetServerSession.mockResolvedValue(null);
      const innerHandler = jest.fn();
      const handler = createContextHandler(innerHandler);
      const request = new Request('https://example.com/api/test');

      const response = await handler(request);

      expect(response.status).toBe(500);
      expect(innerHandler).not.toHaveBeenCalled();
    });

    it('should be usable as a route handler', async () => {
      // Pattern: export const GET = createContextHandler(async (req: NextRequest, { user, repos }: RequestContext) => {...})
      const handler = createContextHandler(async (req: Request, { user, repos }: RequestContext) => {
        return Response.json({ userId: user.id });
      });

      const request = new Request('https://example.com/api/test');
      const response = await handler(request);

      const body = await response.json();
      expect(body).toEqual({ userId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' });
    });
  });

  describe('createContextParamsHandler', () => {
    it('should create handler that provides context with params', async () => {
      const innerHandler = jest.fn().mockResolvedValue(
        Response.json({ id: 'char-1' })
      );
      const handler = createContextParamsHandler(innerHandler);
      const request = new Request('https://example.com/api/characters/char-1');
      const context = { params: Promise.resolve({ id: 'char-1' }) };

      const response = await handler(request, context);

      expect(innerHandler).toHaveBeenCalledWith(
        request,
        expect.objectContaining({
          user: mockUser,
          repos: mockRepos,
        }),
        { id: 'char-1' }
      );

      const body = await response.json();
      expect(body).toEqual({ id: 'char-1' });
    });

    it('should await params promise before processing', async () => {
      let resolveParams: any;
      const paramsPromise = new Promise<{ id: string }>((resolve) => {
        resolveParams = resolve;
      });

      const innerHandler = jest.fn().mockResolvedValue(Response.json({ ok: true }));
      const handler = createContextParamsHandler(innerHandler);
      const request = new Request('https://example.com/api/test');
      const context = { params: paramsPromise };

      const responsePromise = handler(request, context);

      // Handler shouldn't be called yet
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(innerHandler).not.toHaveBeenCalled();

      // Resolve params
      resolveParams({ id: 'test-1' });
      await responsePromise;

      expect(innerHandler).toHaveBeenCalledWith(
        request,
        expect.anything(),
        { id: 'test-1' }
      );
    });

    it('should return 500 when session fails', async () => {
      mockGetServerSession.mockResolvedValue(null);

      const innerHandler = jest.fn();
      const handler = createContextParamsHandler(innerHandler);
      const request = new Request('https://example.com/api/test');
      const context = { params: Promise.resolve({ id: 'test-1' }) };

      const response = await handler(request, context);

      expect(response.status).toBe(500);
      expect(innerHandler).not.toHaveBeenCalled();
    });

    it('should be usable as a route handler with params', async () => {
      // Pattern: export const GET = createContextParamsHandler(...)
      const handler = createContextParamsHandler(
        async (req: Request, { user }: RequestContext, { id }: { id: string }) => {
          return Response.json({ userId: user.id, characterId: id });
        }
      );

      const request = new Request('https://example.com/api/characters/char-1');
      const context = { params: Promise.resolve({ id: 'char-1' }) };
      const response = await handler(request, context);

      const body = await response.json();
      expect(body).toEqual({ userId: 'ffffffff-ffff-ffff-ffff-ffffffffffff', characterId: 'char-1' });
    });
  });

  describe('a body that cannot be read, in a handler with a catch of its own', () => {
    const post = (body: string) => new Request('http://localhost/api/v1/things', { method: 'POST', body });
    const answering = (status: number) => createContextHandler(async (request: Request) => {
      try {
        await request.json();
        throw new Error('the work itself failed');
      } catch {
        return Response.json({ error: 'Failed to save the thing' }, { status });
      }
    });

    it('answers 400 where the handler answered a server error', async () => {
      const response = await answering(500)(post('{"a":'));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('Request body could not be parsed as JSON');
    });

    it('leaves a server error alone when the body was read', async () => {
      const response = await answering(500)(post('{"a":1}'));
      expect(response.status).toBe(500);
      expect((await response.json()).error).toBe('Failed to save the thing');
    });

    it('leaves an answer the handler chose for the caller alone', async () => {
      const response = await answering(422)(post('{"a":'));
      expect(response.status).toBe(422);
    });
  });

  describe('the undeclared-action 400 at the wrapper', () => {
    it('createContextHandler refuses an undeclared action before building any context', async () => {
      const handler = jest.fn();
      const routeHandler = createContextHandler(handler);
      const response = await routeHandler(new Request('https://example.com/api/v1/tags?action=merge', { method: 'POST' }));

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'Unknown action: merge', availableActions: [] });
      expect(handler).not.toHaveBeenCalled();
      expect(mockGetServerSession).not.toHaveBeenCalled();
    });

    it('answers before the start-up wait and the 423', async () => {
      startupState.isPepperResolved.mockReturnValue(false);
      startupState.getPepperState.mockReturnValue('needs-passphrase');
      startupState.isReady.mockReturnValue(false);
      try {
        const routeHandler = createContextParamsHandler(jest.fn());
        const response = await routeHandler(
          new Request('https://example.com/api/v1/memories/m1?action=zzz', { method: 'PUT' }),
          { params: Promise.resolve({ id: 'm1' }) }
        );
        expect(response.status).toBe(400);
        expect(startupState.waitForReady).not.toHaveBeenCalled();
      } finally {
        startupState.isPepperResolved.mockReturnValue(true);
        startupState.getPepperState.mockReturnValue('resolved');
        startupState.isReady.mockReturnValue(true);
      }
    });

    it('lets a declared action through to the handler', async () => {
      const handler = jest.fn().mockResolvedValue(Response.json({ ok: true }));
      const routeHandler = createContextParamsHandler(handler);
      const response = await routeHandler(
        new Request('https://example.com/api/v1/characters/c1?action=favorite', { method: 'POST' }),
        { params: Promise.resolve({ id: 'c1' }) }
      );
      expect(response.status).toBe(200);
      expect(handler).toHaveBeenCalled();
    });

    it('createContextFreeHandler refuses an undeclared action and otherwise runs the handler as it is', async () => {
      const handler = jest.fn().mockResolvedValue(Response.json({ ok: true }));
      const routeHandler = createContextFreeHandler(handler);

      const refused = await routeHandler(new Request('https://example.com/api/v1/system/unlock?action=zzz', { method: 'POST' }));
      expect(refused.status).toBe(400);
      expect(handler).not.toHaveBeenCalled();

      const context = { params: Promise.resolve({ themeId: 't1' }) };
      const request = new Request('https://example.com/api/v1/themes/t1?action=tokens', { method: 'GET' });
      const response = await routeHandler(request, context);
      expect(response.status).toBe(200);
      expect(handler).toHaveBeenCalledWith(request, context);
      expect(mockGetServerSession).not.toHaveBeenCalled();
    });
  });

  describe('exists', () => {
    it('should return true for defined values', () => {
      expect(exists({ id: 'test' })).toBe(true);
      expect(exists('string')).toBe(true);
      expect(exists(0)).toBe(true);
      expect(exists(false)).toBe(true);
      expect(exists([])).toBe(true);
    });

    it('should return false for null', () => {
      expect(exists(null)).toBe(false);
    });

    it('should return false for undefined', () => {
      expect(exists(undefined)).toBe(false);
    });

    it('should work as type guard', () => {
      const resource: { id: string } | null = { id: 'test' };

      if (exists(resource)) {
        // TypeScript should know resource is not null
        expect(resource.id).toBe('test');
      }
    });
  });

  describe('a request and the lock (lib/process/stoppable-runs.ts)', () => {
    const {
      allowRunsAfterUnlock, currentRunStopSignal, stopRunsForLock, untilRunStopped,
    } = require('@/lib/process/stoppable-runs');
    const request = () => new Request('http://localhost/api/v1/things?secret=1', { method: 'POST' });
    const never = () => new Promise(() => undefined);

    afterEach(() => allowRunsAfterUnlock());

    it('stops waiting for a model and answers 423, as the gate does', async () => {
      const wrote = jest.fn();
      const answer = createContextHandler(async () => {
        await untilRunStopped(never);
        wrote();
        return Response.json({ success: true });
      })(request());
      await new Promise((resolve) => setImmediate(resolve));
      await stopRunsForLock();

      const response = await answer;
      expect(response.status).toBe(423);
      expect(await response.json()).toEqual({ error: 'Locked', unlockUrl: '/unlock', pepperState: 'needs-passphrase' });
      expect(wrote).not.toHaveBeenCalled();
    });

    it('answers 423 when the route turned the stop into its own 500', async () => {
      const answer = createContextHandler(async () => {
        try {
          await untilRunStopped(never);
        } catch {
          return Response.json({ error: 'Failed to paint' }, { status: 500 });
        }
        return Response.json({});
      })(request());
      await new Promise((resolve) => setImmediate(resolve));
      await stopRunsForLock();
      expect((await answer).status).toBe(423);
    });

    it('answers 423 when the route caught the stop and answered with less than was asked for', async () => {
      const answer = createContextHandler(async () => {
        const title = await untilRunStopped(never).catch(() => null);
        return Response.json({ success: true, title });
      })(request());
      await new Promise((resolve) => setImmediate(resolve));
      await stopRunsForLock();
      expect((await answer).status).toBe(423);
    });

    it('sends the answer of a request that finished its work in time', async () => {
      const answer = createContextParamsHandler(async () => {
        const signal = currentRunStopSignal();
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
        return Response.json({ saved: true });
      })(request(), { params: Promise.resolve({ id: 'a' }) });
      await new Promise((resolve) => setImmediate(resolve));
      await stopRunsForLock();
      const response = await answer;
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ saved: true });
    });

    it('answers 423 for one that outlives the wait, and never sends what it says later', async () => {
      let finish!: (response: Response) => void;
      const answer = createContextHandler(() => new Promise<Response>((resolve) => { finish = resolve; }))(request());
      await new Promise((resolve) => setImmediate(resolve));
      await stopRunsForLock(20);

      const response = await answer;
      expect(response.status).toBe(423);
      const late = Response.json({ picture: 'too late' });
      finish(late);
      await new Promise((resolve) => setImmediate(resolve));
      expect((await answer).status).toBe(423);
    });

    it('refuses a request that passes the gate while the lock is under way', async () => {
      const locking = stopRunsForLock();
      const handler = jest.fn();
      expect((await createContextHandler(handler)(request())).status).toBe(423);
      expect(handler).not.toHaveBeenCalled();
      await locking;
    });
  });
});
