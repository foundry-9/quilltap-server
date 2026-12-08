/**
 * Unit Tests for API Action Middleware
 * Tests lib/api/middleware/actions.ts: the dispatch primitives, typed by a
 * verb's registry entry (lib/api/contract/), and the wrapper's refusal of an
 * undeclared action.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware/context';
import {
  getActionParam,
  dispatchAction,
  withActionDispatch,
  withCollectionActionDispatch,
  isValidAction,
  getQueryParamsWithoutAction,
  refuseUndeclaredAction,
} from '@/lib/api/middleware/actions';

// Verb entries as the registry writes them.
const CHARACTER_POST = { actions: { favorite: {}, export: {}, avatar: {} } } as const;
const CHARACTER_POST_WITH_DEFAULT = { default: {}, actions: { favorite: {}, export: {}, avatar: {} } } as const;
const COLLECTION_POST = { actions: { 'ai-wizard': {}, 'quick-create': {}, import: {} } } as const;
const COLLECTION_POST_WITH_DEFAULT = { default: {}, actions: { 'ai-wizard': {}, 'quick-create': {}, import: {} } } as const;
const PROJECT_DELETE = { default: {}, actions: { 'remove-character': {}, 'reset-state': {} } } as const;
const PROJECT_DELETE_NO_DEFAULT = { actions: { 'remove-character': {}, 'reset-state': {} } } as const;

type Handler = (request: NextRequest, context: RequestContext, params: Record<string, string>) => Promise<NextResponse>;
const handlerMock = (body: unknown) => jest.fn<Handler>(async () => NextResponse.json(body));

describe('API Action Middleware', () => {
  describe('getActionParam', () => {
    it('should extract action parameter from URL', () => {
      const request = new NextRequest('https://example.com/api/test?action=favorite');
      const action = getActionParam(request);
      expect(action).toBe('favorite');
    });

    it('should return null when no action parameter', () => {
      const request = new NextRequest('https://example.com/api/test');
      const action = getActionParam(request);
      expect(action).toBeNull();
    });

    it('should return first value when multiple action parameters', () => {
      const request = new NextRequest('https://example.com/api/test?action=first&action=second');
      const action = getActionParam(request);
      expect(action).toBe('first');
    });

    it('should return empty string for empty action value', () => {
      const request = new NextRequest('https://example.com/api/test?action=');
      const action = getActionParam(request);
      expect(action).toBe('');
    });
  });

  describe('withActionDispatch', () => {
    let mockContext: RequestContext;
    let mockHandlers: Record<string, jest.Mock<Handler>>;

    beforeEach(() => {
      mockContext = {
        user: { id: 'user-1', email: 'test@example.com' } as RequestContext['user'],
        repos: {} as any,
        session: { user: { id: 'user-1' } } as any,
      };

      mockHandlers = {
        favorite: handlerMock({ action: 'favorite' }),
        export: handlerMock({ action: 'export' }),
        avatar: handlerMock({ action: 'avatar' }),
      };
    });

    it('should dispatch to correct handler based on action param', async () => {
      const request = new NextRequest('https://example.com/api/test?action=favorite');
      const params = { id: 'char-1' };
      const handler = withActionDispatch(CHARACTER_POST, { favorite: mockHandlers.favorite, export: mockHandlers.export, avatar: mockHandlers.avatar });

      const response = await handler(request, mockContext, params);
      
      expect(mockHandlers.favorite).toHaveBeenCalledWith(request, mockContext, params);
      expect(mockHandlers.export).not.toHaveBeenCalled();
      expect(mockHandlers.avatar).not.toHaveBeenCalled();

      const body = await response.json();
      expect(body).toEqual({ action: 'favorite' });
    });

    it('should call default handler when no action param', async () => {
      const request = new NextRequest('https://example.com/api/test');
      const params = { id: 'char-1' };
      const defaultHandler = handlerMock({ action: 'default' });
      const handler = withActionDispatch(
        CHARACTER_POST_WITH_DEFAULT,
        { favorite: mockHandlers.favorite, export: mockHandlers.export, avatar: mockHandlers.avatar },
        defaultHandler
      );

      const response = await handler(request, mockContext, params);
      
      expect(defaultHandler).toHaveBeenCalledWith(request, mockContext, params);
      expect(mockHandlers.favorite).not.toHaveBeenCalled();

      const body = await response.json();
      expect(body).toEqual({ action: 'default' });
    });

    it('should return 400 error when action not found and no default handler', async () => {
      const request = new NextRequest('https://example.com/api/test?action=unknown');
      const params = { id: 'char-1' };
      const handler = withActionDispatch(CHARACTER_POST, { favorite: mockHandlers.favorite, export: mockHandlers.export, avatar: mockHandlers.avatar });

      const response = await handler(request, mockContext, params);
      
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body).toEqual({
        error: 'Unknown action: unknown',
        availableActions: ['favorite', 'export', 'avatar'],
      });
    });

    it('should return 400 error when no action param and no default handler', async () => {
      const request = new NextRequest('https://example.com/api/test');
      const params = { id: 'char-1' };
      const handler = withActionDispatch(CHARACTER_POST, { favorite: mockHandlers.favorite, export: mockHandlers.export, avatar: mockHandlers.avatar });

      const response = await handler(request, mockContext, params);
      
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body).toEqual({
        error: 'Action parameter required',
        availableActions: ['favorite', 'export', 'avatar'],
      });
    });

    it('should pass params correctly to handler', async () => {
      const request = new NextRequest('https://example.com/api/characters/char-1?action=favorite');
      const params = { id: 'char-1', another: 'value' };
      const handler = withActionDispatch(CHARACTER_POST, { favorite: mockHandlers.favorite, export: mockHandlers.export, avatar: mockHandlers.avatar });

      await handler(request, mockContext, params);
      
      expect(mockHandlers.favorite).toHaveBeenCalledWith(request, mockContext, params);
    });

    it('holds the table to the verb entry at compile time', () => {
      const h = mockHandlers.favorite;
      // A missing action.
      // @ts-expect-error -- `avatar` is declared and has no handler
      withActionDispatch(CHARACTER_POST, { favorite: h, export: h });
      // An extra action, written.
      // @ts-expect-error -- `rename` is not declared
      withActionDispatch(CHARACTER_POST, { favorite: h, export: h, avatar: h, rename: h });
      // An extra action, spread in.
      const more = { rename: h };
      // @ts-expect-error -- a spread-in key is checked too
      withActionDispatch(CHARACTER_POST, { favorite: h, export: h, avatar: h, ...more });
      // A verb with a default needs the fallback.
      // @ts-expect-error -- the entry has a default
      withActionDispatch(CHARACTER_POST_WITH_DEFAULT, { favorite: h, export: h, avatar: h });
      // A verb without one refuses it.
      // @ts-expect-error -- the entry has no default
      withActionDispatch(CHARACTER_POST, { favorite: h, export: h, avatar: h }, h);
      // A verb with no actions does not dispatch at all.
      // @ts-expect-error -- no actions declared
      withActionDispatch({ default: {} } as const, {}, h);
      expect(true).toBe(true);
    });

    it('should preserve request context through dispatch', async () => {
      const request = new NextRequest('https://example.com/api/test?action=favorite&extra=param');
      const params = { id: 'test-id' };
      const handler = withActionDispatch(CHARACTER_POST, { favorite: mockHandlers.favorite, export: mockHandlers.export, avatar: mockHandlers.avatar });

      await handler(request, mockContext, params);
      
      const calledRequest = mockHandlers.favorite.mock.calls[0][0];
      expect(calledRequest.url).toContain('extra=param');
    });
  });

  describe('withCollectionActionDispatch', () => {
    let mockContext: RequestContext;
    let mockHandlers: Record<string, jest.Mock<Handler>>;

    beforeEach(() => {
      mockContext = {
        user: { id: 'user-1', email: 'test@example.com' } as RequestContext['user'],
        repos: {} as any,
        session: { user: { id: 'user-1' } } as any,
      };

      mockHandlers = {
        'ai-wizard': handlerMock({ action: 'ai-wizard' }),
        'quick-create': handlerMock({ action: 'quick-create' }),
        import: handlerMock({ action: 'import' }),
      };
    });

    it('should dispatch to collection action handler', async () => {
      const request = new NextRequest('https://example.com/api/characters?action=ai-wizard');
      const handler = withCollectionActionDispatch(COLLECTION_POST, {
        'ai-wizard': mockHandlers['ai-wizard'],
        'quick-create': mockHandlers['quick-create'],
        import: mockHandlers.import,
      });

      const response = await handler(request, mockContext);
      
      expect(mockHandlers['ai-wizard']).toHaveBeenCalledWith(request, mockContext, {});

      const body = await response.json();
      expect(body).toEqual({ action: 'ai-wizard' });
    });

    it('should use default handler for collection without action', async () => {
      const request = new NextRequest('https://example.com/api/characters');
      const defaultHandler = handlerMock({ action: 'create' });
      const handler = withCollectionActionDispatch(
        COLLECTION_POST_WITH_DEFAULT,
        { 'ai-wizard': mockHandlers['ai-wizard'], 'quick-create': mockHandlers['quick-create'], import: mockHandlers.import },
        defaultHandler
      );

      const response = await handler(request, mockContext);
      
      expect(defaultHandler).toHaveBeenCalledWith(request, mockContext, {});

      const body = await response.json();
      expect(body).toEqual({ action: 'create' });
    });

    it('should return 400 for unknown collection action', async () => {
      const request = new NextRequest('https://example.com/api/characters?action=unknown');
      const handler = withCollectionActionDispatch(COLLECTION_POST, {
        'ai-wizard': mockHandlers['ai-wizard'],
        'quick-create': mockHandlers['quick-create'],
        import: mockHandlers.import,
      });

      const response = await handler(request, mockContext);
      
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe('Unknown action: unknown');
    });
  });

  describe('isValidAction', () => {
    const validActions = ['create', 'update', 'delete'] as const;

    it('should return true for valid action', () => {
      expect(isValidAction('create', validActions)).toBe(true);
      expect(isValidAction('update', validActions)).toBe(true);
      expect(isValidAction('delete', validActions)).toBe(true);
    });

    it('should return false for invalid action', () => {
      expect(isValidAction('invalid', validActions)).toBe(false);
      expect(isValidAction('unknown', validActions)).toBe(false);
    });

    it('should return false for null action', () => {
      expect(isValidAction(null, validActions)).toBe(false);
    });

    it('should return false for empty string', () => {
      expect(isValidAction('', validActions)).toBe(false);
    });

    it('should be case-sensitive', () => {
      expect(isValidAction('CREATE', validActions)).toBe(false);
      expect(isValidAction('Create', validActions)).toBe(false);
    });
  });

  describe('getQueryParamsWithoutAction', () => {
    it('should extract all query params except action', () => {
      const request = new NextRequest(
        'https://example.com/api/test?action=favorite&limit=10&offset=20'
      );
      const params = getQueryParamsWithoutAction(request);
      
      expect(params).toEqual({
        limit: '10',
        offset: '20',
      });
      expect(params).not.toHaveProperty('action');
    });

    it('should return empty object when only action param present', () => {
      const request = new NextRequest('https://example.com/api/test?action=favorite');
      const params = getQueryParamsWithoutAction(request);
      
      expect(params).toEqual({});
    });

    it('should return empty object when no params present', () => {
      const request = new NextRequest('https://example.com/api/test');
      const params = getQueryParamsWithoutAction(request);
      
      expect(params).toEqual({});
    });

    it('should handle multiple params with same name', () => {
      const request = new NextRequest(
        'https://example.com/api/test?action=favorite&tag=a&tag=b'
      );
      const params = getQueryParamsWithoutAction(request);
      
      // URLSearchParams.forEach returns last value for duplicate keys
      expect(params).toHaveProperty('tag');
      expect(params.tag).toMatch(/^(a|b)$/); // Could be either depending on implementation
      expect(params).not.toHaveProperty('action');
    });

    it('should preserve param values with special characters', () => {
      const request = new NextRequest(
        'https://example.com/api/test?action=export&name=Test%20Name&tag=sci-fi'
      );
      const params = getQueryParamsWithoutAction(request);
      
      expect(params).toEqual({
        name: 'Test Name',
        tag: 'sci-fi',
      });
    });
  });

  describe('dispatchAction', () => {
    // The thunk map a route handler builds inside its own closure: each thunk
    // has already captured req / ctx / the loaded entity.
    function thunks() {
      return {
        'remove-character': jest.fn(async () => NextResponse.json({ removed: 'character' })),
        'reset-state': jest.fn(async () => NextResponse.json({ reset: true })),
      };
    }

    it('runs the fallback when there is no action parameter at all', async () => {
      const request = new NextRequest('https://example.com/api/v1/projects/p1');
      const map = thunks();
      const fallback = jest.fn(async () => NextResponse.json({ deleted: true }));

      const response = await dispatchAction(request, PROJECT_DELETE, map, fallback);

      expect(fallback).toHaveBeenCalledTimes(1);
      expect(map['remove-character']).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toEqual({ deleted: true });
    });

    it('runs the matching thunk for a known action', async () => {
      const request = new NextRequest('https://example.com/api/v1/projects/p1?action=reset-state');
      const map = thunks();
      const fallback = jest.fn(async () => NextResponse.json({ deleted: true }));

      const response = await dispatchAction(request, PROJECT_DELETE, map, fallback);

      expect(map['reset-state']).toHaveBeenCalledTimes(1);
      expect(fallback).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toEqual({ reset: true });
    });

    it('never lets an unknown action fall through to the fallback', async () => {
      // This is the rule the whole helper exists for: on a DELETE route the
      // fallback deletes the entity, so a typo must be a 400, not a deletion.
      const request = new NextRequest('https://example.com/api/v1/projects/p1?action=clear-mount-point');
      const map = thunks();
      const fallback = jest.fn(async () => NextResponse.json({ deleted: true }));

      const response = await dispatchAction(request, PROJECT_DELETE, map, fallback);

      expect(fallback).not.toHaveBeenCalled();
      expect(map['remove-character']).not.toHaveBeenCalled();
      expect(map['reset-state']).not.toHaveBeenCalled();
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: 'Unknown action: clear-mount-point',
        availableActions: ['remove-character', 'reset-state'],
      });
    });

    it('treats a bare ?action= as an unknown action, not as no action', async () => {
      const request = new NextRequest('https://example.com/api/v1/projects/p1?action=');
      const fallback = jest.fn(async () => NextResponse.json({ deleted: true }));

      const response = await dispatchAction(request, PROJECT_DELETE, thunks(), fallback);

      expect(fallback).not.toHaveBeenCalled();
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe('Unknown action: ');
    });

    it('answers 400 "Action parameter required" when the route has no fallback and no action', async () => {
      const request = new NextRequest('https://example.com/api/v1/files/f1');

      const response = await dispatchAction(request, PROJECT_DELETE_NO_DEFAULT, thunks());

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: 'Action parameter required',
        availableActions: ['remove-character', 'reset-state'],
      });
    });

    it('does not treat inherited object keys as actions', async () => {
      const request = new NextRequest('https://example.com/api/v1/projects/p1?action=toString');

      const response = await dispatchAction(request, PROJECT_DELETE_NO_DEFAULT, thunks());

      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe('Unknown action: toString');
    });

    it('passes a thunk\'s rejection through untouched', async () => {
      const request = new NextRequest('https://example.com/api/v1/projects/p1?action=reset-state');
      const boom = new Error('boom');
      const map = { 'reset-state': jest.fn(async (): Promise<NextResponse> => { throw boom; }) };

      await expect(dispatchAction(request, { actions: { 'reset-state': {} } } as const, map)).rejects.toBe(boom);
    });

    it('accepts plain Response thunks for routes that stream bytes', async () => {
      const request = new NextRequest('https://example.com/api/v1/themes/t1?action=export');
      const map = { export: async () => new Response('zip-bytes', { status: 200 }) };

      const response = await dispatchAction(request, { default: {}, actions: { export: {} } } as const, map, async () =>
        NextResponse.json({})
      );

      await expect(response.text()).resolves.toBe('zip-bytes');
    });
  });

  describe('withActionDispatch — strict empty action', () => {
    it('sends a bare ?action= to the unknown-action 400, not the default handler', async () => {
      const request = new NextRequest('https://example.com/api/test?action=');
      const defaultHandler = jest.fn(async () => NextResponse.json({ ok: true }));
      const handler = withActionDispatch({ default: {}, actions: { favorite: {} } } as const, { favorite: jest.fn(async () => NextResponse.json({})) }, defaultHandler);

      const response = await handler(request, {} as RequestContext, {});

      expect(defaultHandler).not.toHaveBeenCalled();
      expect(response.status).toBe(400);
    });
  });

  describe('refuseUndeclaredAction (the request wrappers\' check)', () => {
    it('lets a request with no action through', () => {
      expect(refuseUndeclaredAction(new NextRequest('https://example.com/api/v1/tags', { method: 'POST' }))).toBeNull();
    });

    it('lets a declared action through', () => {
      const request = new NextRequest('https://example.com/api/v1/characters/c1?action=favorite', { method: 'POST' });
      expect(refuseUndeclaredAction(request)).toBeNull();
    });

    it('answers an undeclared action with the unknown-action 400 and the verb\'s names', async () => {
      const request = new NextRequest('https://example.com/api/v1/tags?action=merge', { method: 'POST' });
      const response = refuseUndeclaredAction(request);
      expect(response?.status).toBe(400);
      await expect(response?.json()).resolves.toEqual({ error: 'Unknown action: merge', availableActions: [] });
    });

    it('reads the request\'s own verb: an action of another verb is undeclared', async () => {
      // `favorite` is a POST action on characters/[id]; GET does not answer it.
      const request = new NextRequest('https://example.com/api/v1/characters/c1?action=favorite', { method: 'GET' });
      const response = refuseUndeclaredAction(request);
      expect(response?.status).toBe(400);
      const body = await response?.json();
      expect(body.error).toBe('Unknown action: favorite');
      expect(body.availableActions).toContain('export');
    });

    it('treats a bare ?action= as an unknown action', () => {
      const request = new NextRequest('https://example.com/api/v1/tags/t1?action=', { method: 'DELETE' });
      expect(refuseUndeclaredAction(request)?.status).toBe(400);
    });

    it('passes a path outside the registry', () => {
      const request = new NextRequest('https://example.com/api/not-a-route?action=zzz', { method: 'POST' });
      expect(refuseUndeclaredAction(request)).toBeNull();
    });
  });
});
