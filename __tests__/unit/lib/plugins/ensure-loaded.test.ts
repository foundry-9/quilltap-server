/**
 * ensurePluginsLoaded() (#1462): lazily loads plugins when the plugin loader
 * is not initialized (including after a failed load), shares one in-flight load
 * across concurrent callers, and never throws when the load fails.
 */

jest.unmock('@/lib/llm/plugin-factory');

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: jest.fn(() => log) } };
});

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(),
  initializePlugins: jest.fn(),
}));

jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: {
    isInitialized: jest.fn(),
    createLLMProvider: jest.fn(),
    hasProvider: jest.fn(),
    getProviderNames: jest.fn(() => []),
  },
}));

import { logger } from '@/lib/logger';
import { ENSURE_PLUGINS_LOADED_TIMEOUT_MS, ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded';
import { createLLMProvider } from '@/lib/llm/plugin-factory';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { initializePlugins, isPluginSystemInitialized, PLUGIN_CHOICES_RETRY_MS } from '@/lib/plugins/loader';

describe('ensurePluginsLoaded (#1462)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('stops waiting for a load that does not finish, and does not throw', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(isPluginSystemInitialized).mockReturnValue(false);
      jest.mocked(initializePlugins).mockReturnValue(new Promise(() => undefined));

      let settled = false;
      const waiting = ensurePluginsLoaded().then(() => {
        settled = true;
      });
      await jest.advanceTimersByTimeAsync(ENSURE_PLUGINS_LOADED_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await waiting;

      expect(settled).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('did not finish in time'), expect.any(Object));
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not call initializePlugins when the loader is already initialized', async () => {
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true);

    await ensurePluginsLoaded();

    expect(initializePlugins).not.toHaveBeenCalled();
  });

  it('calls initializePlugins once when uninitialized, and three concurrent calls share it', async () => {
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sharedFlight: Promise<unknown> | null = null;
    let starts = 0;

    // Mirror initializePlugins()'s real behavior: concurrent callers join one in-flight promise.
    jest.mocked(initializePlugins).mockImplementation(() => {
      if (!sharedFlight) {
        starts++;
        sharedFlight = gate.then(() => ({
          kind: 'loaded',
          stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
          warnings: [],
          errors: [],
          unreadFolders: [],
        }));
      }
      return sharedFlight as ReturnType<typeof initializePlugins>;
    });

    const calls = [ensurePluginsLoaded(), ensurePluginsLoaded(), ensurePluginsLoaded()];
    release();
    await Promise.all(calls);

    expect(starts).toBe(1);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'loaded' }),
    );
  });

  it('resolves without throwing and logs at warn when the load ends as failed', async () => {
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false);
    jest.mocked(initializePlugins).mockResolvedValueOnce({
      kind: 'failed',
      stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
      warnings: [],
      errors: [{ plugin: 'system', error: 'boom' }],
    });

    await expect(ensurePluginsLoaded()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'failed' }),
    );
  });

  it('createLLMProvider loads plugins again when providerRegistry.isInitialized() is true but the loader is not initialized', async () => {
    jest.mocked(providerRegistry.isInitialized).mockReturnValue(true);
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false);
    jest.mocked(initializePlugins).mockResolvedValueOnce({
      kind: 'loaded',
      stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
      warnings: [],
      errors: [],
      unreadFolders: [],
    });
    const fakeProvider = { sendMessage: jest.fn() };
    jest.mocked(providerRegistry.createLLMProvider).mockReturnValue(fakeProvider as never);

    const provider = await createLLMProvider('OPENAI');

    expect(initializePlugins).toHaveBeenCalledTimes(1);
    expect(provider).toBe(fakeProvider);
  });

  it('logs the failed-load warning at most once per PLUGIN_CHOICES_RETRY_MS window (#1464)', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));
      jest.mocked(isPluginSystemInitialized).mockReturnValue(false);
      jest.mocked(initializePlugins).mockResolvedValue({
        kind: 'failed',
        stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
        warnings: [],
        errors: [{ plugin: 'system', error: 'boom' }],
      });

      await ensurePluginsLoaded();
      await ensurePluginsLoaded();
      await ensurePluginsLoaded();

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.debug).toHaveBeenCalledTimes(2);

      jest.advanceTimersByTime(PLUGIN_CHOICES_RETRY_MS);
      await ensurePluginsLoaded();

      expect(logger.warn).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
