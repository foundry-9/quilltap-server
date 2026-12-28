/**
 * `GET /api/v1/plugins/[name]?action=get-config` answers an error when the
 * saved settings cannot be read, never 200 with the defaults (refactor 5.1,
 * S1.P5). The Configure form opens on this answer and saves every field it
 * shows, so a form opened on the defaults replaces what is stored.
 *
 * The repository is real, over an in-memory table; a failed read is a table
 * that is gone. The plugin and its fields are invented.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { GET } from '@/server/routes/v1/plugins/[name]/route';
import { getPlugin, pluginRegistry } from '@/lib/plugins/registry';
import { getServerSession } from '@/lib/auth/session';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import { resolveWebCapabilities } from '@/lib/tools/web-capabilities';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { SQLiteCollection } from '@/lib/database/backends/sqlite/backend';
import { PluginConfigRepository } from '@/lib/database/repositories/plugin-config.repository';
import { classifySchemaColumns, generateDDL } from '@/lib/database/schema-translator';
import { PluginConfigSchema } from '@/lib/schemas/types';
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories';

jest.mock('@/lib/plugins/registry', () => ({
  getPlugin: jest.fn(),
  pluginRegistry: { has: jest.fn(() => true), get: jest.fn() },
}));

// `better-sqlite3` is mocked by name; the real driver loads by path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PLUGIN = 'qtap-plugin-signal-lamp';
const MANIFEST = {
  name: PLUGIN,
  title: 'Signal Lamp',
  configSchema: [{ key: 'interval', type: 'number', default: 30, min: 5, max: 120 }],
};

let db: DatabaseType;
const mockRepos = createMockRepositoryContainer() as any;

const getConfig = () => (GET as any)(
  new Request(`http://localhost/api/v1/plugins/${PLUGIN}?action=get-config`),
  { params: Promise.resolve({ name: PLUGIN }) },
) as Promise<Response>;

function save(pluginName: string, config: string): void {
  const now = '2026-11-01T00:00:00.000Z';
  db.prepare('INSERT INTO plugin_configs (id, pluginName, config, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)')
    .run('11111111-1111-4111-8111-111111111111', pluginName, config, now, now);
}

beforeEach(() => {
  db = new Database(':memory:');
  for (const sql of generateDDL('plugin_configs', PluginConfigSchema)) db.exec(sql);
  const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns('plugin_configs', PluginConfigSchema);
  const repository = new PluginConfigRepository();
  jest.spyOn(repository as never, 'getCollection').mockResolvedValue(
    new SQLiteCollection(db, 'plugin_configs', jsonColumns, arrayColumns, booleanColumns, [], []) as never,
  );
  mockRepos.pluginConfigs = repository;
  jest.mocked(getRepositories).mockReturnValue(mockRepos);
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos);
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos);
  jest.mocked(pluginRegistry.get).mockReturnValue({ manifest: MANIFEST } as never);
  jest.mocked(getPlugin).mockReturnValue({ manifest: MANIFEST } as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  db.close();
});

it('answers the saved settings', async () => {
  save(PLUGIN, '{"interval":45}');
  const res = await getConfig();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ config: { interval: 45 }, hasUserConfig: true });
});

it('answers the defaults for a plugin with nothing saved', async () => {
  const res = await getConfig();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ config: { interval: 30 }, hasUserConfig: false });
});

it.each([
  ['cannot be read', () => { save(PLUGIN, '{"interval":45}'); db.exec('DROP TABLE plugin_configs'); }],
  ['do not validate', () => save(PLUGIN, '"forty-five"')],
])('answers an error, and no settings, when the saved settings %s', async (_what, breakRead) => {
  breakRead();
  const res = await getConfig();
  expect(await res.json()).not.toHaveProperty('config');
  expect(res.status).toBe(500);
});

it('a tool list still answers, with curl left out, when the settings of curl cannot be read', async () => {
  jest.spyOn(toolRegistry, 'hasPlugin').mockReturnValue(true);
  db.exec('DROP TABLE plugin_configs');
  await expect(resolveWebCapabilities(mockRepos, 'user-1')).resolves.toMatchObject({ curlConfigured: false });
});
