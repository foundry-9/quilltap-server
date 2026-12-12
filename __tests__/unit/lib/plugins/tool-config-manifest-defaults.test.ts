/**
 * @jest-environment node
 *
 * #602: a tool plugin's manifest `configSchema` defaults were shown by the
 * settings form (`get-config`) but never reached a tool call, which got the
 * saved settings, else `getDefaultConfig()`, else `{}`. Both now come from
 * `effectivePluginConfig`: manifest defaults, then `getDefaultConfig()`, then
 * the saved settings.
 */

import type { ToolPlugin } from '@quilltap/plugin-sdk';
import { NextRequest } from 'next/server';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { getPlugin, pluginRegistry } from '@/lib/plugins/registry';
import { GET as pluginGet } from '@/app/api/v1/plugins/[name]/route';
import { createMockRepositoryContainer, setupAuthMocks } from '../fixtures/mock-repositories';

jest.mock('@/lib/plugins/registry', () => ({
  getPlugin: jest.fn(),
  pluginRegistry: { has: jest.fn(), get: jest.fn() },
}));

const MANIFEST = {
  name: 'qtap-plugin-almanac',
  title: 'Almanac',
  configSchema: [
    { key: 'units', type: 'select', default: 'metric' },
    { key: 'depth', type: 'number', default: 3 },
    { key: 'note', type: 'text' },
  ],
};

function plugin(defaults?: Record<string, unknown>): ToolPlugin {
  return {
    metadata: { toolName: 'almanac', displayName: 'Almanac', description: 'Almanac', category: 'utility' },
    getToolDefinitions: async () => [],
    executeByName: async () => ({ success: true, result: null }),
    validateInput: () => true,
    formatResults: () => '',
    ...(defaults ? { getDefaultConfig: () => ({ ...defaults }) } : {}),
  } as unknown as ToolPlugin;
}

async function register(p: ToolPlugin) {
  toolRegistry.reset();
  await toolRegistry.initialize([p], new Map<object, string>([[p, 'qtap-plugin-almanac']]));
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getPlugin).mockImplementation((name: string) => (name === 'qtap-plugin-almanac' ? { manifest: MANIFEST } : null) as never);
  jest.mocked(pluginRegistry.has).mockImplementation((name: string) => name === 'qtap-plugin-almanac');
  jest.mocked(pluginRegistry.get).mockImplementation((name: string) => (name === 'qtap-plugin-almanac' ? { manifest: MANIFEST } : null) as never);
});

describe('toolRegistry.configFor (#602)', () => {
  it('gives the manifest defaults to a plugin with no getDefaultConfig and nothing saved', async () => {
    await register(plugin());
    expect(toolRegistry.configFor('almanac', new Map())).toEqual({ units: 'metric', depth: 3 });
  });

  it('lays getDefaultConfig over the manifest defaults, and saved settings over both', async () => {
    await register(plugin({ depth: 5, region: 'north' }));
    expect(toolRegistry.configFor('almanac', new Map())).toEqual({ units: 'metric', depth: 5, region: 'north' });
    expect(toolRegistry.configFor('almanac', new Map([['almanac', { units: 'imperial' }]]))).toEqual({
      units: 'imperial',
      depth: 5,
      region: 'north',
    });
  });

  it('leaves the manifest layer out for a plugin whose owner is unknown', async () => {
    toolRegistry.reset();
    const p = plugin({ depth: 5 });
    await toolRegistry.initialize([p]);
    expect(toolRegistry.configFor('almanac', new Map())).toEqual({ depth: 5 });
  });
});

describe('GET /api/v1/plugins/[name]?action=get-config answers the same configuration (#602)', () => {
  it('shows what a tool call would get', async () => {
    await register(plugin({ depth: 5 }));
    const repos = createMockRepositoryContainer();
    (repos as any).pluginConfigs = {
      ...(repos as any).pluginConfigs,
      findByPlugin: jest.fn(async () => ({ pluginName: 'qtap-plugin-almanac', config: { units: 'imperial' }, enabled: true })),
    };
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    jest.mocked(getRepositoriesSafe).mockResolvedValue(repos as never);
    setupAuthMocks(jest.mocked(getServerSession) as never, repos, { id: 'user-1', email: 'a@example.com', name: 'Ada' });

    const res = await pluginGet(
      new NextRequest('http://localhost:3000/api/v1/plugins/qtap-plugin-almanac?action=get-config'),
      { params: Promise.resolve({ name: 'qtap-plugin-almanac' }) } as never,
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    const asCalled = toolRegistry.configFor('almanac', new Map([['almanac', { units: 'imperial' }]]));
    expect(body.config).toEqual(asCalled);
    expect(body.config).toEqual({ units: 'imperial', depth: 5 });
  });
});
