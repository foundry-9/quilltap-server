/**
 * `POST /api/v1/system/backup?action=snapshot` through the server's own front
 * door, on a real instance (S16.P4): what `quilltap db backup` asks of a
 * running server. The request cannot say where the copies go, the answer does
 * not say where they are, and another site's page is refused.
 */

jest.unmock('@/lib/auth/session');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));

import '../../helpers/real-instance-mocks';
import fs from 'fs';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getBackupsDir } from '@/lib/paths';
import { handleRequest } from '@/server/app';

let instance: RealInstance;
beforeAll(async () => { instance = await startRealInstance('qtap-snapshot-route', { template: true }); }, 120_000);
afterAll(() => instance.stop());

const ask = (body: unknown, headers: Record<string, string> = {}) =>
  handleRequest(new Request('http://localhost:3000/api/v1/system/backup?action=snapshot', {
    method: 'POST',
    headers: { host: 'localhost:3000', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), { pages: async () => new Response('page') });

const folders = () => fs.readdirSync(getBackupsDir(), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);

it('copies the databases asked for and names the folder, not its place', async () => {
  const response = await ask({ databases: ['main', 'mount-index'] });
  const text = await response.text();
  const answer = JSON.parse(text);

  expect(response.status).toBe(200);
  expect(answer).toEqual({
    folder: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/),
    copies: [
      { database: 'main', file: 'quilltap.db', sizeBytes: expect.any(Number), durationMs: expect.any(Number) },
      { database: 'mount-index', file: 'quilltap-mount-index.db', sizeBytes: expect.any(Number), durationMs: expect.any(Number) },
    ],
  });
  expect(text).not.toContain(instance.baseDir);
  expect(fs.readdirSync(path.join(getBackupsDir(), answer.folder)).sort()).toEqual(['quilltap-mount-index.db', 'quilltap.db']);
});

it('takes no path from the request', async () => {
  const elsewhere = path.join(instance.baseDir, 'elsewhere');
  const response = await ask({ databases: ['main'], out: elsewhere, folder: elsewhere, destPath: elsewhere });
  const { folder } = await response.json();
  expect(fs.existsSync(elsewhere)).toBe(false);
  expect(fs.existsSync(path.join(getBackupsDir(), folder, 'quilltap.db'))).toBe(true);
});

it.each([
  ['another origin', { origin: 'http://pages.example' }],
  ['a cross-site fetch', { 'sec-fetch-site': 'cross-site' }],
  ['another host name', { host: 'pages.example' }],
])('refuses %s, and writes nothing', async (_what, headers) => {
  const before = folders();
  const response = await ask({ databases: ['main'] }, headers);
  expect(response.status).toBe(403);
  expect(folders()).toEqual(before);
});

it.each([[{}], [{ databases: [] }], [{ databases: ['../main'] }]])('refuses %j, and writes nothing', async (body) => {
  const before = folders();
  expect((await ask(body)).status).toBe(400);
  expect(folders()).toEqual(before);
});

it('reports a database that could not be copied, without its path', async () => {
  const mend = instance.breakTable('doc_mount_points');
  try {
    const response = await ask({ databases: ['mount-index', 'main'] });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(text).copies).toEqual([
      { database: 'mount-index', error: expect.any(String) },
      expect.objectContaining({ database: 'main', file: 'quilltap.db' }),
    ]);
    expect(text).not.toContain(instance.baseDir);
  } finally {
    mend();
  }
});
