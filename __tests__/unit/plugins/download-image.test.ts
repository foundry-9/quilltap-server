/**
 * @jest-environment node
 *
 * `downloadImage` in the SDK's `/runtime`: an image a provider answered with
 * a URL, fetched through the host's guarded fetch
 * (refactor-4-17-first-party-plugins.md §5.8, §7 Phase 9). It replaced
 * NanoGPT's and Z.AI's own `remote-image.ts`, which carried a copy of the
 * address classifier and a fetch loop; the cases those files were tested on
 * (`remote-image-download.test.ts`) are kept here, run over the host's real
 * service (`hostSafeFetch` over `lib/net/safe-fetch.ts`) with a scripted
 * transport, and keep their messages: https only, private literals and a
 * redirect to a private address refused, the size capped, base64 and the
 * declared type returned.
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

import type { HostFetch, HostFetchOptions } from '@quilltap/plugin-sdk';
import { downloadImage, callBudgetMs } from '@quilltap/plugin-sdk/runtime';
import { createTestHost, type TestHost } from '@quilltap/plugin-sdk/testing';
import { hostSafeFetch } from '@/lib/plugins/host-services';
import { scriptTransport, scriptedRequests } from '../../helpers/scripted-http-transport';

describe('downloadImage over the real host service', () => {
  let host: TestHost;
  beforeEach(() => {
    host = createTestHost({ safeFetch: hostSafeFetch });
  });
  afterEach(() => host.withdraw());

  it('requires https', async () => {
    await expect(downloadImage('http://example.com/a.png', { label: 'T' })).rejects.toThrow('Image URL must use https');
  });

  it('refuses embedded credentials', async () => {
    await expect(downloadImage('https://u:p@example.com/a.png', { label: 'T' })).rejects.toThrow(
      'Image URL must not carry credentials'
    );
  });

  it('refuses private and mapped literals', async () => {
    for (const u of ['https://127.0.0.1/a.png', 'https://[::1]/a.png', 'https://[::ffff:7f00:1]/a.png', 'https://169.254.169.254/a.png']) {
      await expect(downloadImage(u, { label: 'T' })).rejects.toThrow(/non-public/);
    }
  });

  it('refuses a name that resolves to a private address', async () => {
    await expect(downloadImage('https://rebind.example.com/a.png', { label: 'T' })).rejects.toThrow(/non-public/);
  });

  it('refuses a redirect to a private address', async () => {
    scriptTransport(() => ({ status: 302, headers: { location: 'https://10.0.0.1/x' } }));
    await expect(downloadImage('https://cdn.example.com/a.png', { label: 'T' })).rejects.toThrow(/non-public/);
  });

  it('follows three redirects and refuses a fourth', async () => {
    let hops = 0;
    scriptTransport(() => ({ status: 302, headers: { location: `https://cdn.example.com/hop${++hops}` } }));
    await expect(downloadImage('https://cdn.example.com/a.png', { label: 'T' })).rejects.toThrow(
      'Failed to download T image: too many redirects'
    );
    expect(scriptedRequests()).toHaveLength(4);
  });

  it('caps the size', async () => {
    scriptTransport(() => ({ status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.alloc(26 * 1024 * 1024) }));
    await expect(downloadImage('https://cdn.example.com/a.png', { label: 'T' })).rejects.toThrow('T image exceeds the size limit');
  });

  it('reports a refusal by the server with its status', async () => {
    scriptTransport(() => ({ status: 404, body: 'gone' }));
    await expect(downloadImage('https://cdn.example.com/a.png', { label: 'NanoGPT' })).rejects.toThrow(
      'Failed to download NanoGPT image: HTTP 404'
    );
  });

  it('returns base64 and the declared type', async () => {
    scriptTransport(() => ({ status: 200, headers: { 'content-type': 'image/webp; charset=x' }, body: Buffer.from([1, 2, 3]) }));
    await expect(downloadImage('https://cdn.example.com/a.webp', { label: 'T' })).resolves.toEqual({
      data: 'AQID',
      mimeType: 'image/webp',
    });
  });

  it('calls an undeclared or non-image type image/png', async () => {
    scriptTransport(() => ({ status: 200, headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from([1]) }));
    await expect(downloadImage('https://cdn.example.com/a', { label: 'T' })).resolves.toEqual({ data: 'AQ==', mimeType: 'image/png' });
  });

  it('refuses an empty body', async () => {
    scriptTransport(() => ({ status: 200, headers: { 'content-type': 'image/png' } }));
    await expect(downloadImage('https://cdn.example.com/a.png', { label: 'T' })).rejects.toThrow('Failed to download T image: empty body');
  });
});

describe('what downloadImage asks of the host', () => {
  function fakeHost() {
    const safeFetch = jest.fn<ReturnType<HostFetch>, Parameters<HostFetch>>(async (url) => ({
      url,
      status: 200,
      statusText: 'OK',
      ok: true,
      headers: new Headers({ 'content-type': 'image/png' }),
      body: new Uint8Array([7]),
      truncated: false,
      redirected: false,
    }));
    return { safeFetch, host: createTestHost({ safeFetch }) };
  }

  it('https only, three redirects, 25 MiB and the imageDownload budget by default', async () => {
    const { safeFetch, host } = fakeHost();
    try {
      await downloadImage('https://cdn.example.com/a.png', { label: 'T' });
      const options = safeFetch.mock.calls[0][1] as HostFetchOptions;
      expect(options).toEqual({
        maxBytes: 25 * 1024 * 1024,
        schemes: ['https:'],
        maxRedirects: 3,
        timeoutMs: callBudgetMs('imageDownload'),
      });
      expect(callBudgetMs('imageDownload')).toBe(60_000);
    } finally {
      host.withdraw();
    }
  });

  it('takes the limits it is given', async () => {
    const { safeFetch, host } = fakeHost();
    try {
      await downloadImage('https://cdn.example.com/a.png', { label: 'T', maxBytes: 10, maxRedirects: 0, timeoutMs: 5 });
      expect(safeFetch.mock.calls[0][1]).toEqual({ maxBytes: 10, schemes: ['https:'], maxRedirects: 0, timeoutMs: 5 });
    } finally {
      host.withdraw();
    }
  });

  it('carries the host’s failure code, and names the provider on a timeout', async () => {
    const safeFetch = jest.fn(async () => {
      throw Object.assign(new Error('Request timed out or was aborted (cdn.example.com)'), { code: 'TIMEOUT' });
    });
    const host = createTestHost({ safeFetch });
    try {
      const error = (await downloadImage('https://cdn.example.com/a.png', { label: 'Z.AI' }).catch((e: unknown) => e)) as Error & {
        code?: string;
      };
      expect(error.message).toBe('Failed to download Z.AI image: Request timed out or was aborted (cdn.example.com)');
      expect(error.code).toBe('TIMEOUT');
    } finally {
      host.withdraw();
    }
  });

  it('rejects with HOST_SERVICE_MISSING outside a host', async () => {
    const error = (await downloadImage('https://cdn.example.com/a.png', { label: 'T' }).catch((e: unknown) => e)) as Error & {
      code?: string;
    };
    expect(error.code).toBe('HOST_SERVICE_MISSING');
  });
});
