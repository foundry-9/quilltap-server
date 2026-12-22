import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { clientUuid } from '@/lib/utils/client-uuid';

import { jsonResponse } from '../testing/query-harness';

/**
 * The error and id doors (spec 2 §5.4). They are `lib/` functions, imported
 * and never copied or wrapped; these specs hold what the Angular app relies
 * on, in the bundle the Angular builder makes.
 */
describe('the error door', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('apiFetch throws the status and the parsed body on a refusal', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ error: 'Validation error', message: 'The name is taken' }, 400));

    const failure = await apiFetch('/api/v1/characters').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiFetchError);
    expect((failure as ApiFetchError).status).toBe(400);
    expect((failure as ApiFetchError).info).toEqual({ error: 'Validation error', message: 'The name is taken' });
  });

  it('apiFetch gives nothing for a 204', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    expect(await apiFetch('/api/v1/tags/t1', { method: 'DELETE' })).toBeUndefined();
  });

  it('apiErrorMessage says the server’s sentence, `message` before `error`', () => {
    const category = new ApiFetchError('Request to /x failed: 400', 400, {
      error: 'Validation error',
      message: 'The name is taken',
    });
    const plain = new ApiFetchError('Request to /x failed: 404', 404, { error: 'Character not found' });

    expect(apiErrorMessage(category, 'Could not save')).toBe('The name is taken');
    expect(apiErrorMessage(plain, 'Could not save')).toBe('Character not found');
  });

  it('apiErrorMessage never shows the request text: a body with no sentence gives the fallback', () => {
    const bare = new ApiFetchError('Request to /api/v1/x failed: 500 Internal Server Error', 500, undefined);
    expect(apiErrorMessage(bare, 'The list could not be fetched')).toBe('The list could not be fetched');
    expect(apiErrorMessage('a string', 'The list could not be fetched')).toBe('The list could not be fetched');
    expect(apiErrorMessage(new Error('Failed to fetch'), 'fallback')).toBe('Failed to fetch');
  });

  it('getErrorMessage words any caught value', () => {
    expect(getErrorMessage(new Error('Boom'))).toBe('Boom');
    expect(getErrorMessage('plain')).toBe('plain');
    expect(getErrorMessage({ message: 'from a body' })).toBe('from a body');
    expect(getErrorMessage(null, 'Nothing was said')).toBe('Nothing was said');
    expect(getErrorMessage({}, 'Nothing was said')).toBe('Nothing was said');
  });
});

describe('the id door', () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives a version 4 id', () => {
    expect(clientUuid()).toMatch(UUID_V4);
    expect(clientUuid()).not.toBe(clientUuid());
  });

  it('still gives one over plain HTTP, where the browser has no randomUUID (#705)', () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.fill(0xab);
      return bytes;
    });
    vi.stubGlobal('crypto', { getRandomValues });

    expect(clientUuid()).toMatch(UUID_V4);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });
});
