/**
 * @jest-environment node
 *
 * #579: a search provider is called with its base URL. No setting holds a
 * search base URL today, so the URL is the plugin's declared default: its
 * manifest's `searchProviderConfig.baseUrlDefault`, else the `baseUrlDefault`
 * in the plugin's own `config`. A default that is not an http(s) URL without
 * credentials is not passed on.
 */

import { executeWebSearchTool } from '@/lib/tools/handlers/web-search-handler';
import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry';
import { pluginRegistry } from '@/lib/plugins/registry';
import { rewriteLocalhostUrl } from '@/lib/host-rewrite';
import { getWebSearchSettings } from '@/lib/instance-settings';

jest.mock('@/lib/plugins/search-provider-registry', () => ({
  searchProviderRegistry: { getAllProviders: jest.fn(), getProvider: jest.fn(), getOwningPluginName: jest.fn() },
}));
jest.mock('@/lib/plugins/registry', () => ({
  pluginRegistry: { get: jest.fn() },
}));
jest.mock('@/lib/host-rewrite', () => ({
  rewriteLocalhostUrl: jest.fn((url: string) => url),
}));
jest.mock('@/lib/instance-settings', () => ({
  getWebSearchSettings: jest.fn(async () => ({ providerName: null })),
}));

type ExecuteSearch = (query: string, maxResults: number, apiKey: string, baseUrl?: string) => Promise<unknown>;

/** A keyless search provider, owned by `qtap-plugin-<name>`, whose manifest and config may declare defaults. */
function registerProvider(options: { manifestDefault?: string; configDefault?: string; owned?: boolean }) {
  const executeSearch: jest.Mock<ReturnType<ExecuteSearch>, Parameters<ExecuteSearch>> = jest.fn(async (query: string, _maxResults: number, _apiKey: string, _baseUrl?: string): Promise<unknown> => ({ success: true, results: [], totalFound: 0, query }));
  const provider = {
    metadata: { providerName: 'LIGHTHOUSE', displayName: 'Lighthouse Search', description: 'x', abbreviation: 'LH' },
    config: {
      requiresApiKey: false,
      requiresBaseUrl: false,
      ...(options.configDefault ? { baseUrlDefault: options.configDefault } : {}),
    },
    executeSearch,
    formatResults: () => '',
  };
  jest.mocked(searchProviderRegistry.getAllProviders).mockReturnValue([provider] as never);
  jest.mocked(searchProviderRegistry.getProvider).mockImplementation(
    (name: string) => (name === 'LIGHTHOUSE' ? provider : null) as never,
  );
  jest
    .mocked(searchProviderRegistry.getOwningPluginName)
    .mockImplementation((name: string) => (options.owned !== false && name === 'LIGHTHOUSE' ? 'qtap-plugin-lighthouse' : null));
  jest.mocked(pluginRegistry.get).mockImplementation(
    (name: string) =>
      (name === 'qtap-plugin-lighthouse'
        ? {
            manifest: {
              name,
              searchProviderConfig: {
                providerName: 'LIGHTHOUSE',
                requiresBaseUrl: false,
                ...(options.manifestDefault ? { baseUrlDefault: options.manifestDefault } : {}),
              },
            },
          }
        : null) as never,
  );
  return executeSearch;
}

const search = () => executeWebSearchTool({ query: 'tide tables' }, { userId: 'user-1' });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getWebSearchSettings).mockResolvedValue({ providerName: null });
  jest.mocked(rewriteLocalhostUrl).mockImplementation((url: string) => url);
});

describe('#579: a search provider receives its base URL', () => {
  it('passes the manifest default', async () => {
    const executeSearch = registerProvider({ manifestDefault: 'https://search.lighthouse.test' });
    const result = await search();
    expect(result.success).toBe(true);
    expect(executeSearch).toHaveBeenCalledWith('tide tables', 5, '', 'https://search.lighthouse.test');
  });

  it('prefers the manifest default to the one in the plugin config', async () => {
    const executeSearch = registerProvider({
      manifestDefault: 'https://search.lighthouse.test',
      configDefault: 'https://other.lighthouse.test',
    });
    await search();
    expect(executeSearch.mock.calls[0][3]).toBe('https://search.lighthouse.test');
  });

  it('falls back to the plugin config default when the manifest declares none', async () => {
    const executeSearch = registerProvider({ configDefault: 'https://other.lighthouse.test' });
    await search();
    expect(executeSearch.mock.calls[0][3]).toBe('https://other.lighthouse.test');
  });

  it('falls back to the plugin config default when the registry knows no owning plugin', async () => {
    const executeSearch = registerProvider({ manifestDefault: 'https://search.lighthouse.test', configDefault: 'https://other.lighthouse.test', owned: false });
    await search();
    expect(executeSearch.mock.calls[0][3]).toBe('https://other.lighthouse.test');
  });

  it('passes the default through the localhost rewrite, as a key check does', async () => {
    jest.mocked(rewriteLocalhostUrl).mockImplementation((url: string) => url.replace('localhost', 'host.docker.internal'));
    const executeSearch = registerProvider({ manifestDefault: 'http://localhost:8888' });
    await search();
    expect(rewriteLocalhostUrl).toHaveBeenCalledWith('http://localhost:8888');
    expect(executeSearch.mock.calls[0][3]).toBe('http://host.docker.internal:8888');
  });

  it('passes nothing when no default is declared', async () => {
    const executeSearch = registerProvider({});
    await search();
    expect(executeSearch.mock.calls[0][3]).toBeUndefined();
  });

  it.each([
    ['a file URL', 'file:///etc/passwd'],
    ['a URL with credentials', 'https://user:secret@search.lighthouse.test'],
    ['text that is not a URL', 'search dot lighthouse'],
  ])('passes nothing for %s', async (_label, configDefault) => {
    const executeSearch = registerProvider({ configDefault });
    await search();
    expect(executeSearch.mock.calls[0][3]).toBeUndefined();
  });
});
