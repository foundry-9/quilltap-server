import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';

jest.mock('node:dns', () => ({
  promises: { lookup: jest.fn() },
}));

import { promises as dnsPromises } from 'node:dns';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';

const lookupMock = dnsPromises.lookup as unknown as jest.Mock;

let server: http.Server;
let base: string;
let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;

beforeAll(async () => {
  server = http.createServer((req, res) => handler(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  lookupMock.mockReset();
  handler = (_req, res) => { res.end('ok'); };
});

const code = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return (e as SafeFetchError).code; }
  return 'NO_ERROR';
};

describe('safeFetch destination checks', () => {
  it('refuses non-http schemes', async () => {
    expect(await code(safeFetch('file:///etc/passwd', { maxBytes: 100 }))).toBe('BAD_SCHEME');
    expect(await code(safeFetch('ftp://example.com/x', { maxBytes: 100 }))).toBe('BAD_SCHEME');
  });

  it('refuses private literals, bracketed and mapped IPv6 included', async () => {
    for (const u of ['http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://169.254.169.254/', 'http://0x7f.1/']) {
      expect(await code(safeFetch(u, { maxBytes: 100 }))).toBe('BLOCKED_ADDRESS');
    }
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('refuses localhost names without resolving them', async () => {
    expect(await code(safeFetch('http://localhost:3000/', { maxBytes: 100 }))).toBe('BLOCKED_ADDRESS');
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('refuses a name that resolves to any private address', async () => {
    lookupMock.mockResolvedValue([{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.5', family: 4 }]);
    expect(await code(safeFetch('http://rebind.test/', { maxBytes: 100 }))).toBe('BLOCKED_ADDRESS');
  });

  it('refuses embedded credentials', async () => {
    expect(await code(safeFetch('http://u:p@example.com/', { maxBytes: 100 }))).toBe('BAD_URL');
  });
});

describe('safeFetch transfer behaviour (allowPrivate, local server)', () => {
  it('returns the body', async () => {
    const r = await safeFetch(`${base}/a`, { maxBytes: 100, allowPrivate: true });
    expect(r.status).toBe(200);
    expect(r.text()).toBe('ok');
  });

  it('pins the connection to the validated address', async () => {
    lookupMock.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    const port = new URL(base).port;
    const r = await safeFetch(`http://pinned.test:${port}/`, { maxBytes: 100, allowPrivate: true });
    expect(r.text()).toBe('ok');
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });

  it('aborts when the stream exceeds maxBytes without Content-Length', async () => {
    handler = (_req, res) => {
      res.write(Buffer.alloc(600));
      setTimeout(() => res.end(Buffer.alloc(600)), 10);
    };
    expect(await code(safeFetch(`${base}/big`, { maxBytes: 1000, allowPrivate: true }))).toBe('TOO_LARGE');
  });

  it('refuses early on a declared oversize length', async () => {
    handler = (_req, res) => { res.setHeader('content-length', '5000'); res.end(Buffer.alloc(5000)); };
    expect(await code(safeFetch(`${base}/big`, { maxBytes: 1000, allowPrivate: true }))).toBe('TOO_LARGE');
  });

  it('follows redirects and re-validates each hop', async () => {
    handler = (req, res) => {
      if (req.url === '/start') { res.statusCode = 302; res.setHeader('location', '/end'); res.end(); }
      else res.end('landed');
    };
    const r = await safeFetch(`${base}/start`, { maxBytes: 100, allowPrivate: true });
    expect(r.text()).toBe('landed');
    expect(r.redirected).toBe(true);
  });

  it('stops after too many redirects', async () => {
    handler = (_req, res) => { res.statusCode = 302; res.setHeader('location', '/loop'); res.end(); };
    expect(await code(safeFetch(`${base}/loop`, { maxBytes: 100, allowPrivate: true, maxRedirects: 3 }))).toBe('TOO_MANY_REDIRECTS');
  });

  it('times out', async () => {
    handler = () => { /* never answers */ };
    expect(await code(safeFetch(`${base}/slow`, { maxBytes: 100, allowPrivate: true, timeoutMs: 100 }))).toBe('TIMEOUT');
  });
});

describe('safeFetch when the system refuses the connection at once', () => {
  it('rejects with NETWORK instead of leaving the socket error unhandled', async () => {
    // An address whose family does not match fails inside connect(), before
    // any I/O: the same path as a connection a firewall or a missing route
    // refuses immediately.
    lookupMock.mockResolvedValue([{ address: '::1', family: 4 }]);
    expect(await code(safeFetch('http://refused-at-once.test:9/', { maxBytes: 100, allowPrivate: true }))).toBe('NETWORK');
  });
});

describe('safeFetch options for the plugin service (first-party plugins spec §5.9)', () => {
  it("redirect: 'manual' returns a 3xx unfollowed", async () => {
    let hits = 0;
    handler = (_req, res) => { hits++; res.statusCode = 302; res.setHeader('location', '/elsewhere'); res.end(); };
    const r = await safeFetch(`${base}/start`, { maxBytes: 100, allowPrivate: true, redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/elsewhere');
    expect(r.redirected).toBe(false);
    expect(hits).toBe(1);
  });

  it('asks allowUrl about the first request and refuses with its message, before DNS', async () => {
    const seen: string[] = [];
    const allowUrl = (u: string) => { seen.push(u); return 'not on the list'; };
    const p = safeFetch('http://refused.test/x', { maxBytes: 100, allowUrl });
    await expect(p).rejects.toMatchObject({ code: 'REFUSED', message: 'not on the list' });
    expect(seen).toEqual(['http://refused.test/x']);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('asks allowUrl about every redirect hop', async () => {
    handler = (req, res) => {
      if (req.url === '/start') { res.statusCode = 302; res.setHeader('location', '/blocked'); res.end(); }
      else res.end('landed');
    };
    const seen: string[] = [];
    const allowUrl = (u: string) => { seen.push(new URL(u).pathname); return u.endsWith('/blocked') ? 'hop refused' : null; };
    expect(await code(safeFetch(`${base}/start`, { maxBytes: 100, allowPrivate: true, allowUrl }))).toBe('REFUSED');
    expect(seen).toEqual(['/start', '/blocked']);
  });

  it('is not asked about a URL that fails the scheme or credential checks', async () => {
    const allowUrl = jest.fn(() => null);
    expect(await code(safeFetch('ftp://example.com/', { maxBytes: 100, allowUrl }))).toBe('BAD_SCHEME');
    expect(await code(safeFetch('http://u:p@example.com/', { maxBytes: 100, allowUrl }))).toBe('BAD_URL');
    expect(allowUrl).not.toHaveBeenCalled();
  });

  it("overflow: 'truncate' returns the first maxBytes of a stream", async () => {
    handler = (_req, res) => {
      res.write(Buffer.alloc(600, 'a'));
      setTimeout(() => res.end(Buffer.alloc(600, 'b')), 10);
    };
    const r = await safeFetch(`${base}/big`, { maxBytes: 1000, allowPrivate: true, overflow: 'truncate' });
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBe(1000);
    expect(r.text()).toBe('a'.repeat(600) + 'b'.repeat(400));
  });

  it("overflow: 'truncate' reads a declared oversize length instead of refusing it", async () => {
    handler = (_req, res) => { res.setHeader('content-length', '5000'); res.end(Buffer.alloc(5000, 'c')); };
    const r = await safeFetch(`${base}/big`, { maxBytes: 1000, allowPrivate: true, overflow: 'truncate' });
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBe(1000);
  });

  it('reports a body within the cap as not truncated', async () => {
    const r = await safeFetch(`${base}/a`, { maxBytes: 100, allowPrivate: true, overflow: 'truncate' });
    expect(r.truncated).toBe(false);
    expect(r.text()).toBe('ok');
  });

  it('schemes narrows the schemes allowed', async () => {
    expect(await code(safeFetch(`${base}/a`, { maxBytes: 100, allowPrivate: true, schemes: ['https:'] }))).toBe('BAD_SCHEME');
    const r = await safeFetch(`${base}/a`, { maxBytes: 100, allowPrivate: true, schemes: ['http:'] });
    expect(r.text()).toBe('ok');
  });

  it('sends a byte body with its length', async () => {
    let received: { length?: string; body: string } = { body: '' };
    handler = (req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { received = { length: req.headers['content-length'], body }; res.end('ok'); });
    };
    await safeFetch(`${base}/post`, { maxBytes: 100, allowPrivate: true, method: 'POST', body: new TextEncoder().encode('héllo') });
    expect(received).toEqual({ length: '6', body: 'héllo' });
  });

  it('honours a signal that was aborted before the call', async () => {
    handler = () => { /* never answers */ };
    const controller = new AbortController();
    controller.abort();
    expect(await code(safeFetch(`${base}/slow`, { maxBytes: 100, allowPrivate: true, signal: controller.signal }))).toBe('TIMEOUT');
  });
});

// #555: a server that compresses the body although asked for identity.
describe('safeFetch decodes a body the server compressed anyway', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);

  const serve = (encoding: string, body: Buffer, extra: Record<string, string> = {}) => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-encoding': encoding, 'content-length': String(body.length), ...extra });
      res.end(body);
    };
  };

  it('asks for identity, and returns the PNG bytes of a gzipped PNG', async () => {
    let asked: string | undefined;
    const body = zlib.gzipSync(PNG);
    handler = (req, res) => {
      asked = req.headers['accept-encoding'];
      res.writeHead(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' });
      res.end(body);
    };
    const r = await safeFetch(`${base}/img`, { maxBytes: 1000, allowPrivate: true });
    expect(asked).toBe('identity');
    expect(r.body).toEqual(PNG);
    expect(r.truncated).toBe(false);
    // The headers are as the server sent them.
    expect(r.headers.get('content-encoding')).toBe('gzip');
  });

  it.each([
    ['x-gzip', zlib.gzipSync(PNG)],
    ['deflate', zlib.deflateSync(PNG)],
    ['br', zlib.brotliCompressSync(PNG)],
    ['Identity', PNG],
    ['gzip, br', zlib.brotliCompressSync(zlib.gzipSync(PNG))],
  ])('decodes %s', async (encoding, body) => {
    serve(encoding, body);
    const r = await safeFetch(`${base}/img`, { maxBytes: 1000, allowPrivate: true });
    expect(r.body).toEqual(PNG);
  });

  it('caps the decoded bytes: a small body that inflates past maxBytes is refused (a decompression bomb)', async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(8 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(64 * 1024);
    serve('gzip', bomb);
    const err = await safeFetch(`${base}/bomb`, { maxBytes: 64 * 1024, allowPrivate: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SafeFetchError);
    expect((err as SafeFetchError).code).toBe('TOO_LARGE');
    expect((err as SafeFetchError).message).toBe(`Decoded response exceeds ${64 * 1024} bytes`);
  });

  it("overflow: 'truncate' keeps the first maxBytes of the decoded body", async () => {
    serve('br', zlib.brotliCompressSync(Buffer.alloc(1024 * 1024, 'z')));
    const r = await safeFetch(`${base}/bomb`, { maxBytes: 5000, allowPrivate: true, overflow: 'truncate' });
    expect(r.truncated).toBe(true);
    expect(r.body).toEqual(Buffer.alloc(5000, 'z'));
  });

  it('judges a declared length as the encoded size, not the decoded one', async () => {
    // A declared encoded length over the cap whose body decodes under it
    // (two gzip members, the second empty) is read, not refused up front.
    const small = Buffer.from('tiny');
    const padded = Buffer.concat([zlib.gzipSync(small), zlib.gzipSync(Buffer.alloc(0))]);
    serve('gzip', padded, { 'content-length': String(padded.length) });
    const r = await safeFetch(`${base}/img`, { maxBytes: padded.length - 1, allowPrivate: true });
    expect(r.text()).toBe('tiny');
  });

  it('refuses an encoding it cannot decode, naming it', async () => {
    serve('zstd', PNG);
    const err = await safeFetch(`${base}/img`, { maxBytes: 1000, allowPrivate: true }).catch((e: unknown) => e);
    expect((err as SafeFetchError).code).toBe('BAD_ENCODING');
    expect((err as SafeFetchError).message).toBe('Unsupported Content-Encoding: zstd');
  });

  it('refuses a body that does not decode', async () => {
    serve('gzip', PNG);
    const err = await safeFetch(`${base}/img`, { maxBytes: 1000, allowPrivate: true }).catch((e: unknown) => e);
    expect((err as SafeFetchError).code).toBe('BAD_ENCODING');
    expect((err as SafeFetchError).message).toMatch(/^Could not decode the gzip response body: /);
  });

  it('returns an empty body under an encoding header as empty', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': '0' });
      res.end();
    };
    const r = await safeFetch(`${base}/empty`, { maxBytes: 1000, allowPrivate: true });
    expect(r.status).toBe(200);
    expect(r.body.length).toBe(0);
  });
});
