/**
 * @jest-environment node
 *
 * The curl plugin's transport connects to the addresses it is given and
 * never resolves the URL's host name itself.
 */
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';

import { pinnedFetch } from '@/plugins/dist/qtap-plugin-curl/pinned-fetch';

async function readAll(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) return '';
  const chunks: Uint8Array[] = [];
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('curl plugin: pinnedFetch', () => {
  let server: http.Server;
  let port: number;
  const seen: Array<{ host?: string; method?: string; body: string }> = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.push({ host: req.headers.host, method: req.method, body });
        if (req.url === '/gz') {
          res.writeHead(200, { 'content-encoding': 'gzip', 'x-probe': 'yes' });
          res.end(zlib.gzipSync('compressed hello'));
          return;
        }
        res.writeHead(201, 'Made', { 'content-type': 'text/plain' });
        res.end(`ok ${req.method}`);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('connects to the given address, whatever the host name would resolve to', async () => {
    // `.invalid` never resolves (RFC 6761): only the pinned address can answer.
    const res = await pinnedFetch(
      `http://pinned.invalid:${port}/x`,
      { method: 'POST', headers: new Headers({ 'x-a': '1' }), body: 'payload' },
      [{ address: '127.0.0.1', family: 4 }],
    );
    expect(res.status).toBe(201);
    expect(res.statusText).toBe('Made');
    expect(res.headers.get('content-type')).toBe('text/plain');
    expect(await readAll(res.body)).toBe('ok POST');
    const last = seen[seen.length - 1];
    expect(last.host).toBe(`pinned.invalid:${port}`);
    expect(last.body).toBe('payload');
  });

  it('decodes a gzip body as fetch would', async () => {
    const res = await pinnedFetch(`http://pinned.invalid:${port}/gz`, { method: 'GET', headers: new Headers() }, [
      { address: '127.0.0.1', family: 4 },
    ]);
    expect(await readAll(res.body)).toBe('compressed hello');
    expect(res.headers.get('x-probe')).toBe('yes');
  });

  it('refuses to send without a validated address', async () => {
    await expect(pinnedFetch('http://pinned.invalid/', { method: 'GET', headers: new Headers() }, [])).rejects.toThrow(
      /No validated address/,
    );
  });

  it('aborts on the signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      pinnedFetch(`http://pinned.invalid:${port}/`, { method: 'GET', headers: new Headers(), signal: controller.signal }, [
        { address: '127.0.0.1', family: 4 },
      ]),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
