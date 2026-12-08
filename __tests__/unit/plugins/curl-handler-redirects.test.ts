/**
 * @jest-environment node
 *
 * curl sends every request through the host's guarded fetch (`hostFetch`,
 * the `safeFetch` host service). These run the host's real service, through
 * the test host, over a scripted transport: `node:dns` decides what a name
 * resolves to, and the transport answers each request.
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

jest.mock('html-to-text', () => ({ convert: (t: string) => t }), { virtual: true });

import { createTestHost, type TestHost } from '@quilltap/plugin-sdk/testing';
import { executeCurlRequest } from '@/plugins/dist/qtap-plugin-curl/curl-handler';
import { hostSafeFetch } from '@/lib/plugins/host-services';
import { scriptTransport, scriptedRequests, type ScriptedAnswer } from '../../helpers/scripted-http-transport';

const redirectTo = (loc: string): ScriptedAnswer => ({ status: 302, headers: { location: loc } });

describe('curl plugin: redirects', () => {
  let host: TestHost;
  beforeEach(() => { host = createTestHost({ safeFetch: hostSafeFetch }); });
  afterEach(() => { host.withdraw(); });

  it('refuses a redirect into a private literal', async () => {
    scriptTransport(() => redirectTo('http://169.254.169.254/latest/meta-data'));
    const out = await executeCurlRequest({ url: 'https://api.example.com/a' }, { allowedUrlPatterns: 'api.example.com' });
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/Redirect blocked/);
    expect(scriptedRequests()).toHaveLength(1);
  });

  it('refuses a redirect to a host outside the allowlist', async () => {
    scriptTransport(() => redirectTo('https://other.test/'));
    const out = await executeCurlRequest({ url: 'https://api.example.com/a' }, { allowedUrlPatterns: 'api.example.com' });
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/allowlist/);
  });

  it('refuses a redirect to a name resolving privately', async () => {
    scriptTransport(() => redirectTo('https://rebind.example.com/'));
    const out = await executeCurlRequest({ url: 'https://api.example.com/a' }, { allowedUrlPatterns: '*.example.com' });
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/Redirect blocked/);
  });

  it('follows an allowed redirect and reports the final URL', async () => {
    scriptTransport((url) => (url.endsWith('/a') ? redirectTo('/final') : { status: 200, body: 'done' }));
    const out = await executeCurlRequest({ url: 'https://api.example.com/a' }, { allowedUrlPatterns: 'api.example.com' });
    expect(out.success).toBe(true);
    expect(out.body).toBe('done');
    expect(out.finalUrl).toBe('https://api.example.com/final');
  });

  it('connects each hop only to the addresses its validation checked', async () => {
    scriptTransport((url) => (url.endsWith('/a') ? redirectTo('https://cdn.example.com/b') : { status: 200, body: 'done' }));
    const out = await executeCurlRequest({ url: 'https://api.example.com/a' }, { allowedUrlPatterns: '*.example.com' });
    expect(out.success).toBe(true);
    const calls = scriptedRequests();
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('https://api.example.com/a');
    expect(calls[0].addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
    expect(calls[1].url).toBe('https://cdn.example.com/b');
    expect(calls[1].addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('stops at the hop limit', async () => {
    scriptTransport(() => redirectTo('/again'));
    const out = await executeCurlRequest({ url: 'https://api.example.com/a' }, { allowedUrlPatterns: 'api.example.com' });
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/Too many redirects/);
  });

  it('does not follow when redirects are disabled', async () => {
    scriptTransport(() => redirectTo('https://api.example.com/b'));
    const out = await executeCurlRequest({ url: 'https://api.example.com/a', location: false }, { allowedUrlPatterns: 'api.example.com' });
    expect(out.statusCode).toBe(302);
    expect(scriptedRequests()).toHaveLength(1);
  });
});
