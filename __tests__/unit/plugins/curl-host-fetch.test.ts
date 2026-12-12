/**
 * @jest-environment node
 *
 * curl over the host's guarded fetch (refactor-4-17-first-party-plugins.md
 * §5.9, Phase 7). curl no longer resolves names, classifies addresses,
 * follows redirects or caps its reads: it hands the request to `hostFetch`
 * with its allowlist as `allowUrl`, and turns the host's answer or refusal
 * into the output it always gave.
 *
 * Most cases run the host's real service (`hostSafeFetch` over
 * `lib/net/safe-fetch.ts`) through the test host and a scripted transport;
 * the ones about what curl asks for, or about failures a transport cannot
 * stage quickly, give the test host a fake `safeFetch`.
 */
jest.mock('node:dns', () => ({
  promises: {
    lookup: jest.fn(async (host: string) => {
      if (host === 'rebind.example.com') return [{ address: '10.0.0.9', family: 4 }];
      return [{ address: '93.184.216.34', family: 4 }];
    }),
  },
}));
jest.mock('node:https', () => require('../../helpers/scripted-http-transport').transportModule);
jest.mock('node:http', () => require('../../helpers/scripted-http-transport').transportModule);
jest.mock('html-to-text', () => ({ convert: (t: string) => `rendered:${t.replace(/<[^>]+>/g, '')}` }), { virtual: true });

import { promises as dnsPromises } from 'node:dns';
import type { HostFetch, HostFetchOptions } from '@quilltap/plugin-sdk';
import { createTestHost, type TestHost } from '@quilltap/plugin-sdk/testing';
import { executeCurlRequest } from '@/plugins/dist/qtap-plugin-curl/curl-handler';
import { NOT_IN_ALLOWLIST } from '@/plugins/dist/qtap-plugin-curl/url-validator';
import { hostSafeFetch } from '@/lib/plugins/host-services';
import { scriptTransport, scriptedRequests } from '../../helpers/scripted-http-transport';

const lookup = dnsPromises.lookup as unknown as jest.Mock;
const allow = { allowedUrlPatterns: 'api.example.com' };

describe('curl over the real host service', () => {
  let host: TestHost;
  beforeEach(() => {
    host = createTestHost({ safeFetch: hostSafeFetch });
    lookup.mockClear();
  });
  afterEach(() => host.withdraw());

  it('refuses a URL off the allowlist before resolving or sending anything', async () => {
    scriptTransport(() => ({ status: 200, body: 'never' }));
    const out = await executeCurlRequest({ url: 'https://elsewhere.test/' }, allow);
    expect(out).toMatchObject({ success: false, error: NOT_IN_ALLOWLIST });
    expect(lookup).not.toHaveBeenCalled();
    expect(scriptedRequests()).toHaveLength(0);
  });

  it('refuses every URL when the allowlist is empty', async () => {
    scriptTransport(() => ({ status: 200, body: 'never' }));
    const out = await executeCurlRequest({ url: 'https://api.example.com/' }, { allowedUrlPatterns: '' });
    expect(out.error).toBe(NOT_IN_ALLOWLIST);
    expect(scriptedRequests()).toHaveLength(0);
  });

  it('refuses an allowlisted private literal, first hop or redirect', async () => {
    scriptTransport(() => ({ status: 200, body: 'never' }));
    const first = await executeCurlRequest({ url: 'http://127.0.0.1/' }, { allowedUrlPatterns: '*' });
    expect(first.error).toBe('Access to private/local addresses is blocked: 127.0.0.1');

    scriptTransport(() => ({ status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }));
    const hop = await executeCurlRequest(
      { url: 'https://api.example.com/a' },
      { allowedUrlPatterns: 'api.example.com\n169.254.169.254' },
    );
    expect(hop.error).toBe('Redirect blocked: Access to private/local addresses is blocked: 169.254.169.254');
    expect(scriptedRequests()).toHaveLength(1);
  });

  it('refuses a name that resolves privately', async () => {
    scriptTransport(() => ({ status: 200, body: 'never' }));
    const out = await executeCurlRequest({ url: 'https://rebind.example.com/' }, { allowedUrlPatterns: '*.example.com' });
    expect(out.error).toBe('Access to private/local addresses is blocked: rebind.example.com');
    expect(scriptedRequests()).toHaveLength(0);
  });

  it('keeps its old words for a bad scheme and for credentials in the URL', async () => {
    expect((await executeCurlRequest({ url: 'ftp://api.example.com/x' }, allow)).error).toBe(
      'Invalid protocol: ftp:. Only http and https are allowed.',
    );
    expect((await executeCurlRequest({ url: 'https://u:p@api.example.com/' }, allow)).error).toBe(
      'URLs with embedded credentials are not allowed.',
    );
    expect((await executeCurlRequest({ url: 'not a url' }, allow)).error).toBe('Invalid URL format.');
  });

  it('returns status, headers and body, and asks for an unencoded body', async () => {
    scriptTransport(() => ({ status: 201, statusText: 'Made', headers: { 'X-Probe': 'yes' }, body: 'hello' }));
    const out = await executeCurlRequest(
      { url: 'https://api.example.com/x', header: ['Accept-Encoding: gzip', 'X-A: 1'] },
      allow,
      'Browser/1.0',
    );
    expect(out).toMatchObject({
      success: true,
      statusCode: 201,
      statusText: 'Made',
      headers: { 'x-probe': 'yes' },
      body: 'hello',
      bodyTruncated: false,
    });
    expect(out.finalUrl).toBeUndefined();
    const [sent] = scriptedRequests();
    expect(sent.headers['accept-encoding']).toBe('identity');
    expect(sent.headers['x-a']).toBe('1');
    expect(sent.headers['user-agent']).toBe('Browser/1.0');
  });

  it('sends a JSON body with its content type and length, and drops it on a 303', async () => {
    scriptTransport((url) =>
      url.endsWith('/post') ? { status: 303, headers: { location: '/done' } } : { status: 200, body: 'ok' },
    );
    const out = await executeCurlRequest(
      { url: 'https://api.example.com/post', request: 'POST', data: '{"a":1}' },
      allow,
    );
    expect(out.success).toBe(true);
    const [post, get] = scriptedRequests();
    expect(post).toMatchObject({ method: 'POST', body: '{"a":1}' });
    expect(post.headers['content-type']).toBe('application/json');
    expect(post.headers['content-length']).toBe('7');
    expect(get).toMatchObject({ method: 'GET', body: '' });
    expect(get.headers['content-type']).toBeUndefined();
    expect(out.finalUrl).toBe('https://api.example.com/done');
  });

  it('truncates the body at the configured size', async () => {
    scriptTransport(() => ({ status: 200, body: 'x'.repeat(2000) }));
    const out = await executeCurlRequest({ url: 'https://api.example.com/big' }, { ...allow, maxResponseSize: 1024 });
    expect(out.bodyTruncated).toBe(true);
    expect(out.originalSize).toBe(2000);
    expect(out.body?.startsWith('x'.repeat(1024))).toBe(true);
  });

  it('renders HTML to text when asked', async () => {
    scriptTransport(() => ({ status: 200, headers: { 'content-type': 'text/html' }, body: '<p>Hi</p>' }));
    const out = await executeCurlRequest({ url: 'https://api.example.com/', render: true }, allow);
    expect(out.body).toBe('rendered:Hi');
  });
});

describe('what curl asks of the host', () => {
  const answer = {
    url: 'https://api.example.com/x',
    status: 200,
    statusText: 'OK',
    ok: true,
    headers: new Headers(),
    body: new TextEncoder().encode('body'),
    truncated: false,
    redirected: false,
  };
  let host: TestHost | undefined;
  afterEach(() => host?.withdraw());

  function fakeHost(impl: HostFetch): jest.Mock {
    const fake = jest.fn(impl);
    host = createTestHost({ safeFetch: fake as unknown as HostFetch });
    return fake;
  }

  it('caps the read at 10 MB with truncation, follows by default, and bounds the time', async () => {
    const fake = fakeHost(async () => answer);
    await executeCurlRequest({ url: 'https://api.example.com/x', maxTime: 90 }, allow);
    const options = fake.mock.calls[0][1] as HostFetchOptions;
    expect(options).toMatchObject({
      maxBytes: 10 * 1024 * 1024,
      overflow: 'truncate',
      redirect: 'follow',
      maxRedirects: 5,
      timeoutMs: 60_000,
      method: 'GET',
    });
    expect(options.allowUrl?.('https://api.example.com/y')).toBeNull();
    expect(options.allowUrl?.('https://other.test/')).toBe(NOT_IN_ALLOWLIST);
  });

  it('asks for redirects unfollowed when told not to follow them', async () => {
    const fake = fakeHost(async () => answer);
    await executeCurlRequest({ url: 'https://api.example.com/x' }, { ...allow, followRedirects: false });
    expect((fake.mock.calls[0][1] as HostFetchOptions).redirect).toBe('manual');
  });

  it('reports a body the host cut short as truncated', async () => {
    fakeHost(async () => ({ ...answer, truncated: true }));
    const out = await executeCurlRequest({ url: 'https://api.example.com/x' }, allow);
    expect(out.bodyTruncated).toBe(true);
  });

  it('reports the host’s timeout in seconds', async () => {
    fakeHost(async () => {
      throw Object.assign(new Error('Request timed out or was aborted'), { code: 'TIMEOUT' });
    });
    const out = await executeCurlRequest({ url: 'https://api.example.com/x', maxTime: 5 }, allow);
    expect(out.error).toBe('Request timed out after 5 seconds');
  });

  it('keeps its words for a refused connection', async () => {
    fakeHost(async () => {
      throw Object.assign(new Error('Request failed: connect ECONNREFUSED 93.184.216.34:443'), { code: 'NETWORK' });
    });
    const out = await executeCurlRequest({ url: 'https://api.example.com/x' }, allow);
    expect(out.error).toBe('Connection refused: Server is not accepting connections');
  });

  it('fails plainly outside a host that provides the service', async () => {
    host = createTestHost();
    const out = await executeCurlRequest({ url: 'https://api.example.com/x' }, allow);
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/no safeFetch service/);
  });
});
