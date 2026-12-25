/**
 * The harness's own promise: nothing the server under test sends leaves the
 * machine, and a test whose server tried fails with the host named
 * (`web/e2e/support/egress.ts`). The first three tests go by ordinary product
 * paths: what the stand-in answers, and what is refused in the server and in its
 * job child. The last two try every way out Node has, so that a new Node which
 * opened another would be found.
 *
 * Only names under `.invalid`, which no name server answers, and addresses kept
 * for documentation are used where the choice is ours.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, STAND_IN_PROVIDER, test, type Instance } from '../support/harness';
import { OutsideWatch } from '../support/egress';
import { makeCharacter, makeChat } from '../l11/arrange';

/** xAI, whose image provider has an address of its own that nothing here can point elsewhere. */
const XAI = 'api.x.ai';

async function pretendKey(instance: Instance, provider: string): Promise<string> {
  const { json } = await instance.api<{ apiKey?: { id: string }; id?: string }>('/api/v1/api-keys', {
    method: 'POST',
    body: { provider, label: `Pretence (${provider})`, apiKey: 'not-a-key-only-a-pretence' },
  });
  return (json?.apiKey?.id ?? json?.id) as string;
}

test('the stand-in is reached for chat, and for OpenAI embeddings and moderation', async ({ instance, provider }) => {
  const connection = await instance.api<{ success: boolean }>('/api/v1/connection-profiles?action=test-message', {
    method: 'POST',
    body: { provider: STAND_IN_PROVIDER, baseUrl: provider.baseUrl, modelName: provider.models[0] },
  });
  expect(connection.json?.success).toBe(true);
  expect(provider.chatRequests).toHaveLength(1);

  const asked = (path: string) => provider.requests.filter((request) => request.method === 'POST' && request.path === path);
  const apiKeyId = await pretendKey(instance, 'OPENAI');
  const embedding = await instance.api<{ success: boolean }>('/api/v1/embedding-profiles?action=test', {
    method: 'POST',
    body: { provider: 'OPENAI', apiKeyId, modelName: 'text-embedding-3-small' },
  });
  expect(embedding.json?.success).toBe(true);
  expect(asked('/v1/embeddings')).toHaveLength(1);

  // The Concierge takes its moderation key from a connection profile, and reads a picture's prompt before it is painted.
  await instance.api('/api/v1/connection-profiles', {
    method: 'POST',
    expect: 201,
    body: { name: 'The Censor', provider: 'OPENAI', apiKeyId, modelName: 'gpt-4o-mini' },
  });
  const { json: easel } = await instance.api<{ id: string }>('/api/v1/image-profiles', {
    method: 'POST',
    expect: 201,
    body: { name: 'Near Easel', provider: 'OPENAI', apiKeyId, modelName: 'gpt-image-1', parameters: {} },
  });
  const { json: settings } = await instance.api<{ conciergeSettings: { preScreen: object } }>('/api/v1/settings/chat');
  const concierge = settings!.conciergeSettings;
  await instance.api('/api/v1/settings/chat', {
    method: 'PUT',
    body: { conciergeSettings: { ...concierge, preScreen: { ...concierge.preScreen, enabled: true, scanImagePrompts: true } } },
  });
  await instance.api('/api/v1/images?action=generate', { method: 'POST', body: { prompt: 'A brass lamp', profileId: easel!.id } });
  expect(asked('/v1/moderations').map(({ body }) => body)).toEqual([{ input: 'A brass lamp' }]);
  expect(provider.imageRequests).toHaveLength(1);
  await instance.api('/api/v1/settings/chat', { method: 'PUT', body: { conciergeSettings: concierge } });

  expect(instance.outside.attempts).toEqual([]);
});

test('a key tried at a provider with an address of its own is refused', async ({ instance }) => {
  instance.outside.expectAttempt(XAI);
  const tried = await instance.api<{ valid: boolean }>(`/api/v1/api-keys/${await pretendKey(instance, 'GROK')}?action=test`, { method: 'POST', expect: 400, body: {} });
  expect(tried.json?.valid).toBe(false);
  expect(instance.outside.attempts).toContainEqual({ host: XAI, port: 443, process: 'main.mjs', how: 'connect' });
});

test('the job child is held as the server is', async ({ instance }) => {
  instance.outside.expectAttempt(XAI);
  await instance.api('/api/v1/image-profiles', {
    method: 'POST',
    body: { name: 'Far Easel', provider: 'GROK', apiKeyId: await pretendKey(instance, 'GROK'), modelName: 'grok-imagine-image', isDefault: true, parameters: {} },
  });
  const { id } = await makeCharacter(instance, 'Leopold Finch', {
    physicalDescription: { shortPrompt: 'A thin man in a yellow waistcoat.', fullDescription: 'A thin man in a yellow waistcoat.' },
  });
  const chat = await makeChat(instance, 'A sitting', id);
  // Turning portraits on has each character painted at once, in the job child.
  await instance.api(`/api/v1/chats/${chat}?action=toggle-avatar-generation`, { method: 'POST', body: {} });
  await expect
    .poll(() => instance.outside.attempts, { timeout: 30_000 })
    .toContainEqual({ host: XAI, port: 443, process: 'child-entry.mjs', how: 'connect' });
});

/** Every way out of a Node process, each at a host of its own; prints what each came to, as JSON. */
const WAYS_OUT = `
import dgram from 'node:dgram';
import dns, { lookup } from 'node:dns';
import { lookup as lookupPromise, Resolver } from 'node:dns/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Worker } from 'node:worker_threads';

const code = (error) => error?.cause?.code ?? error?.code ?? 'no error';
const failed = (emitter) => new Promise((done) => {
  emitter.on('error', (error) => done(code(error)));
  for (const event of ['connect', 'response']) emitter.on(event, () => done('reached'));
});
const called = (ask) => new Promise((done) => ask((error) => done(code(error))));
const pinned = (host, options, callback) => callback(null, '192.0.2.1', 4);

const results = {
  fetch: await fetch('https://fetch.invalid/').then(() => 'reached', code),
  address: await fetch('http://192.0.2.7/').then(() => 'reached', code),
  https: await failed(https.get('https://https.invalid/')),
  ownAgent: await failed(http.get({ host: 'own-agent.invalid', agent: new http.Agent({ keepAlive: true }) })),
  noAgent: await failed(https.get({ host: 'no-agent.invalid', agent: false, lookup: pinned })),
  http2: await failed(http2.connect('https://http2.invalid')),
  socket: await failed(net.connect(80, 'socket.invalid')),
  tls: await failed(tls.connect(443, 'tls.invalid')),
  udp: await called((done) => dgram.createSocket('udp4').send('x', 53, 'udp.invalid', done)),
  lookup: await called((done) => lookup('lookup.invalid', done)),
  lookupPromise: await lookupPromise('lookup-promise.invalid').then(() => 'reached', code),
  resolve: await called((done) => dns.resolve4('resolve.invalid', done)),
  resolver: await new Resolver().resolve4('resolver.invalid').then(() => 'reached', code),
  worker: await new Promise((done) => new Worker(
    "Promise.all([import('node:worker_threads'), fetch('https://worker.invalid').then(() => 'reached', (error) => error.cause.code)]).then(([{ parentPort }, said]) => parentPort.postMessage(said))",
    { eval: true },
  ).on('message', done)),
};
console.log(JSON.stringify(results));
process.exit(0);
`;

/** Run a program as the server is run, on a watch of its own, and give back what it printed. */
async function watched(command: string, args: string[], check: (printed: string, watch: OutsideWatch) => void): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'quilltap-e2e-outside-'));
  const watch = await OutsideWatch.start(folder);
  try {
    const child = spawn(command, args, { env: { PATH: process.env.PATH, NODE_ENV: 'production', ...watch.env }, stdio: ['ignore', 'pipe', 'inherit'] });
    let printed = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (printed += text));
    await new Promise((done) => child.once('close', done));
    check(printed, watch);
  } finally {
    await watch.stop();
    rmSync(folder, { recursive: true, force: true });
  }
}

test('every way out of Node is refused, recorded, and reported once', async () => {
  await watched(process.execPath, ['--input-type=module', '--eval', WAYS_OUT], (printed, watch) => {
    const results = JSON.parse(printed) as Record<string, string>;
    expect(Object.entries(results).filter(([, came]) => came !== 'ENETUNREACH' && came !== 'ENOTFOUND')).toEqual([]);
    const hosts = [
      'fetch.invalid', '192.0.2.7', 'https.invalid', 'own-agent.invalid', 'no-agent.invalid', 'http2.invalid', 'socket.invalid',
      'tls.invalid', 'udp.invalid', 'lookup.invalid', 'lookup-promise.invalid', 'resolve.invalid', 'resolver.invalid', 'worker.invalid',
    ];
    expect(watch.attempts.map(({ host }) => host)).toEqual(hosts);
    watch.expectAttempt('fetch.invalid');
    watch.expectAttempt('never-asked.invalid');
    const problem = watch.problem() ?? '';
    expect(problem).not.toContain('- fetch.invalid');
    for (const host of hosts.slice(1)) expect(problem).toContain(`- ${host}`);
    expect(problem).toContain('would try to reach never-asked.invalid, and it did not');
    expect(watch.problem()).toBeNull();
  });
});

test('a program that is not Node is refused at the proxy it is given', async () => {
  await watched('curl', ['--silent', '--output', '/dev/null', '--write-out', '%{http_connect}', 'https://curl.invalid'], (printed, watch) => {
    expect(printed).toBe('403');
    expect(watch.problem()).toContain('- curl.invalid:443 (proxy');
  });
});
