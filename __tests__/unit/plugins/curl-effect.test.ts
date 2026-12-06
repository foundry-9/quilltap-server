/**
 * @jest-environment node
 */
import { plugin } from '@/plugins/dist/qtap-plugin-curl/index';
import { CURL_NO_DELETE_NOTE, CURL_READ_ONLY_NOTE, curlCallEffect, isReadOnlyCurlCall } from '@/plugins/dist/qtap-plugin-curl/curl-tool';
import { isComputedToolEffect, toolEffectSpecFromDeclaration } from '@/lib/tools/effect-types';
import { offeredTools, resolveToolPermit } from '@/lib/tools/effects';

const url = 'https://example.com/';

describe('curl plugin: which calls only read', () => {
  it.each([undefined, 'GET', 'HEAD', 'OPTIONS'])('counts %s as read-only', (request) => {
    expect(isReadOnlyCurlCall(request ? { url, request } : { url })).toBe(true);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('counts %s as not read-only', (request) => {
    expect(isReadOnlyCurlCall({ url, request })).toBe(false);
  });

  it('counts invalid input as a write', () => {
    expect(isReadOnlyCurlCall({})).toBe(false);
    expect(isReadOnlyCurlCall({ url, request: 'get' })).toBe(false);
    expect(isReadOnlyCurlCall({ url, request: 'TRACE' })).toBe(false);
    expect(isReadOnlyCurlCall(null)).toBe(false);
  });
});

describe('curl plugin: the effect of one call', () => {
  it.each([undefined, 'GET', 'HEAD', 'OPTIONS'])('%s reads', (request) => {
    expect(curlCallEffect(request ? { url, request } : { url })).toBe('read');
  });

  it.each(['POST', 'PUT', 'PATCH'])('%s writes', (request) => {
    expect(curlCallEffect({ url, request })).toBe('write');
  });

  it('DELETE destroys: what it removes on another server cannot be got back', () => {
    expect(curlCallEffect({ url, request: 'DELETE' })).toBe('destroy');
  });

  it('counts invalid input as a write, never as a destroy or a read', () => {
    expect(curlCallEffect({})).toBe('write');
    expect(curlCallEffect({ url, request: 'delete' })).toBe('write');
    expect(curlCallEffect({ request: 'DELETE' })).toBe('write');
    expect(curlCallEffect(null)).toBe('write');
  });
});

describe('curl plugin: declared effect', () => {
  const declare = async () => {
    const declared = await plugin.getToolEffects!({});
    const spec = toolEffectSpecFromDeclaration(declared.curl);
    if (!spec || !isComputedToolEffect(spec)) throw new Error('curl should declare a call effect');
    return spec;
  };

  it('is a destroy at most, and says what a read-only turn and a no-deletions turn allow', async () => {
    const spec = await declare();
    expect(spec.maxEffect).toBe('destroy');
    expect(spec.usesAllowedUnder('read')).toBe(CURL_READ_ONLY_NOTE);
    expect(spec.usesAllowedUnder('write')).toBe(CURL_NO_DELETE_NOTE);
    expect(spec.usesAllowedUnder('destroy')).toBeNull();
    expect(spec.usesAllowedUnder('none')).toBeNull();
  });

  it('passes a POST and refuses a DELETE under a write ceiling, and passes both with no ceiling', async () => {
    const ctx = {
      offer: offeredTools(['curl']),
      effectCeiling: 'write' as const,
      pluginToolEffects: new Map([['curl', await declare()]]),
    };
    expect(resolveToolPermit('curl', { url, request: 'POST', data: '{}' }, ctx)).toMatchObject({ permitted: true, effect: 'write' });
    expect(resolveToolPermit('curl', { url, request: 'DELETE' }, ctx)).toMatchObject({
      permitted: false,
      refusal: 'above-ceiling',
      effect: 'destroy',
    });
    const { effectCeiling: _ceiling, ...unlimited } = ctx;
    expect(resolveToolPermit('curl', { url, request: 'DELETE' }, unlimited)).toMatchObject({ permitted: true, effect: 'destroy' });
  });

  it('passes a fetch and refuses a POST under a read ceiling', async () => {
    const ctx = {
      offer: offeredTools(['curl']),
      effectCeiling: 'read' as const,
      pluginToolEffects: new Map([['curl', await declare()]]),
    };
    expect(resolveToolPermit('curl', { url }, ctx)).toMatchObject({ permitted: true, effect: 'read' });
    expect(resolveToolPermit('curl', { url, request: 'POST', data: '{}' }, ctx)).toMatchObject({
      permitted: false,
      effect: 'write',
    });
    expect(resolveToolPermit('curl', { request: 'GET' }, ctx)).toMatchObject({ permitted: false });
  });
});
