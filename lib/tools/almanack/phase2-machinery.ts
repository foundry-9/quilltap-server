/**
 * The Almanack — Phase 2, "Cataloguing the machinery".
 *
 * Plugins, providers, models, API keys, MCP servers and themes: everything the
 * establishment has bolted on, and the state of the caches that describe it.
 *
 * @module lib/tools/almanack/phase2-machinery
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '@/lib/logger';
import { CONTRACT_VERSION, SDK_VERSION } from '@quilltap/plugin-sdk';
import { getAllPlugins, pluginRegistry } from '@/lib/plugins/registry';
import { getPluginLoadFailures } from '@/lib/plugins/loader';
import {
  deriveProviderCapabilities,
  getAllProviders,
  getConfigRequirements,
  getProvidersByCapability,
  providerRegistry,
} from '@/lib/plugins/provider-registry';
import { getNpmPluginsDir } from '@/lib/paths';
import { getAllThemes, getThemeStats } from '@/lib/themes/theme-registry';
import { isIconName } from '@/lib/icons/registry';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveCheapLLMSelectionForUser } from '@/lib/llm/cheap-llm-user-selection';
import { getErrorMessage } from '@/lib/error-utils';
import { withoutDiskPaths } from '@/lib/public-error-text';
import { readConciergeSettings } from '@/lib/concierge/resolver';
import { describeWebSearchBackends } from '@/lib/tools/handlers/web-search-handler';
import { getAllSearchProviders, hasSearchProvider } from '@/lib/plugins/search-provider-registry';
import type { LoadedPlugin } from '@/lib/plugins/manifest-loader';
import { mainCount, mainRows, num } from './db';
import type {
  ApiKeyUsageRow,
  DesignatedProfileInfo,
  EmbeddingProviderInfo,
  ImageProviderInfo,
  MCPServersInfo,
  ModelInfo,
  PluginBreakdown,
  PluginInfo,
  ProviderInfo,
  ProviderModelCacheRow,
  ThemeListItem,
  ThemeReportInfo,
  WebSearchInfo,
} from './types';
import { readOr } from '@/lib/database/repositories/read-or';
import { getInstanceSettings } from '@/lib/instance-settings';

const moduleLogger = logger.child({ module: 'almanack:machinery' });

/** package.json is more current than the manifest, so prefer it when readable. */
async function getPluginVersion(plugin: LoadedPlugin): Promise<string> {
  if (plugin.packageVersion) return plugin.packageVersion;
  try {
    const packageJsonPath = path.join(plugin.pluginPath, 'package.json');
    const content = await fs.readFile(packageJsonPath, 'utf-8');
    const pkgJson = JSON.parse(content);
    return pkgJson.version || plugin.manifest.version;
  } catch {
    return plugin.manifest.version;
  }
}

/** No plugins at all — the section's shape when the collector fails. */
export function emptyPluginBreakdown(): PluginBreakdown {
  return {
    enabled: [],
    disabled: [],
    byCapability: [],
    npmInstalled: 0,
    bundled: 0,
    pluginConfigRows: 0,
    characterPluginDataRows: 0,
    hostContract: CONTRACT_VERSION,
    sdkVersion: SDK_VERSION,
    refused: [],
    failedToLoad: [],
  };
}

/** How much of the reason a plugin is not running the report prints: enough to name the cause. */
const PLUGIN_REASON_LIMIT = 200;

/**
 * Collect plugin information, broken down by capability kind and by where the
 * plugin came from (npm-installed into the data dir vs shipped in the bundle).
 *
 * Also lists the plugins the last scan refused. A refused plugin is in neither
 * the enabled nor the disabled list, so without this it is absent from the
 * report altogether, and "my plugin does not appear" is the very thing a
 * report is asked to explain. A plugin that is switched on but whose module
 * did not load is listed among the enabled ones, and again, with the reason,
 * among those that failed to load.
 */
export async function collectPluginInfo(userId: string): Promise<PluginBreakdown> {
  moduleLogger.debug('Collecting plugin information');

  const allPlugins = getAllPlugins();
  const npmDir = getNpmPluginsDir();

  const enabled: PluginInfo[] = [];
  const disabled: PluginInfo[] = [];
  const capabilityCounts = new Map<string, number>();

  for (const plugin of allPlugins) {
    const version = await getPluginVersion(plugin);
    const installedFromNpm = plugin.pluginPath.startsWith(npmDir);

    const info: PluginInfo = {
      name: plugin.manifest.name,
      title: plugin.manifest.title,
      version,
      capabilities: plugin.capabilities,
      enabled: plugin.enabled,
      installedFromNpm,
    };

    for (const capability of plugin.capabilities) {
      capabilityCounts.set(capability, (capabilityCounts.get(capability) ?? 0) + 1);
    }

    (plugin.enabled ? enabled : disabled).push(info);
  }

  enabled.sort((a, b) => a.title.localeCompare(b.title));
  disabled.sort((a, b) => a.title.localeCompare(b.title));

  const [pluginConfigRows, characterPluginDataRows] = await Promise.all([
    mainCount(`SELECT COUNT(*) AS n FROM "plugin_configs"`, [], 'machinery.pluginConfigs'),
    mainCount(
      `SELECT COUNT(*) AS n FROM "character_plugin_data"`,
      [],
      'machinery.characterPluginData',
    ),
  ]);

  void userId; // plugin rows are instance-global in the single-user model

  const refused = pluginRegistry
    .getErrors()
    .map(entry => ({ plugin: entry.plugin, reason: entry.error.slice(0, PLUGIN_REASON_LIMIT) }))
    .sort((a, b) => a.plugin.localeCompare(b.plugin));
  const failedToLoad = [...getPluginLoadFailures()]
    .map(([plugin, errors]) => ({
      plugin,
      reason: withoutDiskPaths(errors.join('; ')).slice(0, PLUGIN_REASON_LIMIT),
    }))
    .sort((a, b) => a.plugin.localeCompare(b.plugin));
  moduleLogger.debug('Collected plugin information', {
    plugins: allPlugins.length,
    refused: refused.length,
    failedToLoad: failedToLoad.length,
  });

  return {
    enabled,
    disabled,
    byCapability: [...capabilityCounts.entries()]
      .map(([capability, count]) => ({ capability, count }))
      .sort((a, b) => b.count - a.count || a.capability.localeCompare(b.capability)),
    npmInstalled: [...enabled, ...disabled].filter(p => p.installedFromNpm).length,
    bundled: [...enabled, ...disabled].filter(p => !p.installedFromNpm).length,
    pluginConfigRows,
    characterPluginDataRows,
    hostContract: CONTRACT_VERSION,
    sdkVersion: SDK_VERSION,
    refused,
    failedToLoad,
  };
}

/** Every API-key label a registered provider could ask for. */
export function collectApiKeyTypes(): string[] {
  const apiKeyTypes: string[] = [];
  for (const provider of getAllProviders()) {
    const config = getConfigRequirements(provider.metadata.providerName);
    if (config?.requiresApiKey) {
      apiKeyTypes.push(config.apiKeyLabel || `${provider.metadata.displayName} API Key`);
    }
  }
  for (const provider of getAllSearchProviders()) {
    if (provider.config.requiresApiKey) {
      apiKeyTypes.push(provider.config.apiKeyLabel || `${provider.metadata.displayName} API Key`);
    }
  }
  return apiKeyTypes.sort((a, b) => a.localeCompare(b));
}

/** Provider registry, annotated with whether this instance has it configured. */
export async function collectProviderInfo(): Promise<ProviderInfo[]> {
  moduleLogger.debug('Collecting provider information');

  const repos = getRepositories();
  const apiKeys = await repos.connections.getApiKeys();
  const configuredProviders = new Set(apiKeys.map(k => k.provider));

  const connectionProfiles = await repos.connections.findAll();
  for (const profile of connectionProfiles) {
    configuredProviders.add(profile.provider);
  }

  return getAllProviders()
    .map((provider): ProviderInfo => {
      const config = getConfigRequirements(provider.metadata.providerName);
      const capabilities = deriveProviderCapabilities(provider);
      return {
        name: provider.metadata.providerName,
        displayName: provider.metadata.displayName,
        configured: configuredProviders.has(provider.metadata.providerName),
        capabilities: {
          chat: capabilities.chat,
          imageGeneration: capabilities.imageGeneration,
          embeddings: capabilities.embeddings,
          webSearch: capabilities.webSearch,
        },
        requiresApiKey: config?.requiresApiKey ?? true,
        requiresBaseUrl: config?.requiresBaseUrl ?? false,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/**
 * Fetch available models per configured provider.
 *
 * Prefers the `provider_models` cache; only falls back to a live API call when
 * the cache is cold. This is the slowest collector in the whole report when the
 * cache is empty, which is why it sits inside a phase that runs its collectors
 * in parallel.
 */
export async function collectModels(): Promise<ModelInfo[]> {
  moduleLogger.debug('Collecting models from providers');

  const repos = getRepositories();
  const globalRepos = getRepositories();
  const apiKeys = await repos.connections.getApiKeys();
  const connectionProfiles = await repos.connections.findAll();
  const modelsByProvider: ModelInfo[] = [];

  const keysByProvider = new Map<string, typeof apiKeys[0]>();
  for (const key of apiKeys) {
    if (key.isActive && !keysByProvider.has(key.provider)) {
      keysByProvider.set(key.provider, key);
    }
  }

  const baseUrlByProvider = new Map<string, string>();
  for (const profile of connectionProfiles) {
    if (profile.baseUrl && !baseUrlByProvider.has(profile.provider)) {
      baseUrlByProvider.set(profile.provider, profile.baseUrl);
    }
  }

  for (const [providerName, apiKeyRecord] of keysByProvider) {
    try {
      const provider = providerRegistry.getProvider(providerName);
      if (!provider) {
        // A search plugin's key (Brave, Serper) sits in the same key store and
        // is no LLM provider; only a key nothing claims is worth a warning.
        if (hasSearchProvider(providerName)) {
          moduleLogger.debug('API key belongs to a search provider; no models to list', {
            providerName,
          });
        } else {
          moduleLogger.warn('Provider not found in registry', { providerName });
        }
        continue;
      }

      const cachedModels = await globalRepos.providerModels.findByProvider(providerName, 'chat');
      if (cachedModels.length > 0) {
        modelsByProvider.push({
          provider: providerName,
          models: cachedModels
            .map(m => m.modelId)
            .sort((a, b) => a.localeCompare(b))
            .slice(0, 50),
        });
        continue;
      }

      // Cold cache — go and ask. The registry wrapper applies localhost URL
      // rewriting and returns [] for providers with no discovery endpoint.
      const models = await providerRegistry.getAvailableModels(
        providerName,
        apiKeyRecord.key_value,
        baseUrlByProvider.get(providerName),
      );

      if (models.length > 0) {
        modelsByProvider.push({
          provider: providerName,
          models: [...models].sort((a, b) => a.localeCompare(b)).slice(0, 50),
        });
      } else if (provider.text?.getModelInfo) {
        modelsByProvider.push({
          provider: providerName,
          models: provider.text
            .getModelInfo()
            .map(m => m.id || m.name)
            .sort((a, b) => a.localeCompare(b)),
        });
      }
    } catch (error) {
      modelsByProvider.push({
        provider: providerName,
        models: [],
        error: getErrorMessage(error),
      });
    }
  }

  // Providers that need no key (Ollama, llama.cpp) never appear in the loop
  // above. List the ones a connection profile uses, from the cache alone — a
  // local server may well be switched off, and a report should not wait on it.
  const keylessProviders = new Set(
    connectionProfiles.map(p => p.provider).filter(name => !keysByProvider.has(name)),
  );
  for (const providerName of keylessProviders) {
    if (!providerRegistry.getProvider(providerName)) continue;
    const cachedModels = await globalRepos.providerModels.findByProvider(providerName, 'chat');
    if (cachedModels.length === 0) continue;
    modelsByProvider.push({
      provider: providerName,
      models: cachedModels
        .map(m => m.modelId)
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 50),
    });
  }

  return modelsByProvider.sort((a, b) => a.provider.localeCompare(b.provider));
}

/**
 * Freshness of the model-discovery cache.
 *
 * A stale cache is exactly how the OpenRouter discovery regression presented —
 * the model list looked plausible and was months old — so the newest
 * `updatedAt` per provider is worth a column of its own.
 */
export async function collectProviderModelCache(): Promise<ProviderModelCacheRow[]> {
  const rows = await mainRows<{
    provider: string;
    total: number;
    chat: number;
    image: number;
    embedding: number;
    newestUpdatedAt: string | null;
  }>(
    `SELECT "provider"                                                       AS provider,
            COUNT(*)                                                         AS total,
            SUM(CASE WHEN "modelType" = 'chat' THEN 1 ELSE 0 END)            AS chat,
            SUM(CASE WHEN "modelType" = 'image' THEN 1 ELSE 0 END)           AS image,
            SUM(CASE WHEN "modelType" = 'embedding' THEN 1 ELSE 0 END)       AS embedding,
            MAX("updatedAt")                                                 AS newestUpdatedAt
     FROM "provider_models"
     GROUP BY "provider"
     ORDER BY "provider"`,
    [],
    'machinery.providerModelCache',
  );

  return rows.map(r => ({
    provider: r.provider,
    total: num(r.total),
    chat: num(r.chat),
    image: num(r.image),
    embedding: num(r.embedding),
    newestUpdatedAt: r.newestUpdatedAt ?? null,
  }));
}

/**
 * API keys per provider, with the never-used ones called out.
 *
 * A key that has never once been used is either a spare or a mistake, and the
 * column that tells them apart already exists.
 */
export async function collectApiKeyUsage(userId: string): Promise<ApiKeyUsageRow[]> {
  const rows = await mainRows<{
    provider: string;
    total: number;
    active: number;
    neverUsed: number;
    lastUsed: string | null;
  }>(
    `SELECT "provider"                                            AS provider,
            COUNT(*)                                              AS total,
            SUM(CASE WHEN "isActive" = 1 THEN 1 ELSE 0 END)       AS active,
            SUM(CASE WHEN "lastUsed" IS NULL THEN 1 ELSE 0 END)   AS neverUsed,
            MAX("lastUsed")                                       AS lastUsed
     FROM "api_keys"
     WHERE "userId" = ?
     GROUP BY "provider"
     ORDER BY "provider"`,
    [userId],
    'machinery.apiKeyUsage',
  );

  return rows.map(r => ({
    provider: r.provider,
    total: num(r.total),
    active: num(r.active),
    neverUsed: num(r.neverUsed),
    lastUsed: r.lastUsed ?? null,
  }));
}

/** The three fields the report shows for a designated profile; `{}` when there is none. */
function designated(
  profile: { provider: string; modelName: string; name: string } | null | undefined,
): DesignatedProfileInfo {
  if (!profile) return {};
  return { provider: profile.provider, model: profile.modelName, profileName: profile.name };
}

/**
 * The cheap background worker as the selection ladder actually resolves it
 * from the Cheap LLM settings — not merely the first profile flagged isCheap,
 * which the strategy may not use.
 */
export async function collectCheapLLMInfo(): Promise<DesignatedProfileInfo> {
  const repos = getRepositories();
  const chatSettings = await getInstanceSettings();
  const resolved = await resolveCheapLLMSelectionForUser(repos, chatSettings);
  if (!resolved) return {};
  const { selection, allProfiles } = resolved;
  const profile = allProfiles.find(p => p.id === selection.connectionProfileId);
  return {
    provider: selection.provider,
    model: selection.modelName,
    ...(profile ? { profileName: profile.name } : {}),
  };
}

/** The Concierge desk's image prompt crafter, if configured. */
export async function collectImagePromptLLMInfo(): Promise<DesignatedProfileInfo> {
  const repos = getRepositories();
  const chatSettings = await getInstanceSettings();

  const profileId = readConciergeSettings(chatSettings).imagePromptProfileId;
  if (!profileId) return {};

  return designated(await repos.connections.findById(profileId));
}

/** The default embedding profile. */
export async function collectEmbeddingInfo(): Promise<DesignatedProfileInfo> {
  return designated(await getRepositories().embeddingProfiles.findDefault());
}

/** A provider plugin as {@link collectProvidersWithModels} sees it. */
type CapableProvider = ReturnType<typeof getProvidersByCapability>[number];

/**
 * Every provider with `capability`, listing its models of `modelType` from the
 * discovery cache first and, when the cache is cold, from `staticModels` —
 * the plugin's own hard-coded list, if it ships one.
 */
async function collectProvidersWithModels(
  capability: Parameters<typeof getProvidersByCapability>[0],
  modelType: 'image' | 'embedding',
  staticModels: (provider: CapableProvider) => Array<{ id?: string; name: string }> | undefined,
): Promise<Array<{ provider: string; displayName: string; models: string[] }>> {
  const globalRepos = getRepositories();
  const result: Array<{ provider: string; displayName: string; models: string[] }> = [];

  for (const provider of getProvidersByCapability(capability)) {
    let models: string[] = [];
    const cachedModels = await globalRepos.providerModels.findByProvider(
      provider.metadata.providerName,
      modelType,
    );
    if (cachedModels.length > 0) {
      models = cachedModels.map(m => m.modelId);
    } else {
      const fallback = staticModels(provider);
      if (fallback) models = fallback.map(m => m.id || m.name);
    }
    result.push({
      provider: provider.metadata.providerName,
      displayName: provider.metadata.displayName,
      models: models.sort((a, b) => a.localeCompare(b)),
    });
  }

  return result.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Image-capable providers and their models (cache first, static fallback). */
export function collectImageProviders(): Promise<ImageProviderInfo[]> {
  return collectProvidersWithModels('imageGeneration', 'image', provider =>
    provider.image?.getModels?.(),
  );
}

/** Embedding-capable providers and their models (cache first, static fallback). */
export function collectEmbeddingProviders(): Promise<EmbeddingProviderInfo[]> {
  return collectProvidersWithModels('embeddings', 'embedding', provider =>
    provider.embedding?.getModels?.(),
  );
}

/** No search backend installed. */
export function emptyWebSearch(): WebSearchInfo {
  return { providers: [], active: null, legacySerperEnv: false };
}

/** The installed web-search backends and the one a search would run on. */
export async function collectWebSearch(userId: string): Promise<WebSearchInfo> {
  moduleLogger.debug('Collecting web search backends', { userId });
  const described = await describeWebSearchBackends(userId);
  return {
    providers: [...described.providers].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    active: described.active,
    legacySerperEnv: described.legacySerperEnv,
  };
}

/** No MCP servers configured, with the reconnect dials at their defaults. */
export function emptyMCPServers(): MCPServersInfo {
  return {
    configured: 0,
    enabled: 0,
    serverNames: [],
    autoReconnect: true,
    maxReconnectAttempts: 5,
  };
}

/** MCP server configuration — names only, never URLs or auth fields. */
export async function collectMCPServers(): Promise<MCPServersInfo> {
  const defaults = emptyMCPServers();

  try {
    const mcpConfig = await getRepositories().pluginConfigs.findByPlugin('qtap-plugin-mcp');
    if (!mcpConfig) return defaults;

    const config = mcpConfig.config as Record<string, unknown>;
    let servers: Array<Record<string, unknown>> = [];
    if (config.servers) {
      try {
        servers =
          typeof config.servers === 'string'
            ? JSON.parse(config.servers)
            : Array.isArray(config.servers)
              ? config.servers
              : [];
      } catch {
        moduleLogger.debug('Failed to parse MCP servers config');
      }
    }

    const serverNames: string[] = [];
    let enabledCount = 0;
    for (const server of servers) {
      serverNames.push((server.displayName || server.name || 'Unnamed Server') as string);
      if (server.enabled === true) enabledCount++;
    }

    return {
      configured: servers.length,
      enabled: enabledCount,
      serverNames,
      autoReconnect: (config.autoReconnect as boolean) ?? true,
      maxReconnectAttempts: (config.maxReconnectAttempts as number) ?? 5,
    };
  } catch (error) {
    moduleLogger.warn('Failed to collect MCP server configuration', {
      error: getErrorMessage(error),
    });
    return defaults;
  }
}

/** Nothing read: no themes known, and no colour mode, which the report says instead of the default. */
export function emptyThemeInfo(): ThemeReportInfo {
  return {
    activeThemeId: null,
    colorMode: null,
    stats: { total: 0, withDarkMode: 0, refused: 0, errors: 0 },
    themes: [],
    themesWithIcons: 0,
    totalIconOverrides: 0,
    totalUnknownIconOverrides: 0,
  };
}

/**
 * Theme inventory, including icon-override statistics.
 *
 * An override whose name is not a canonical `IconName` takes effect on exactly
 * nothing — it is a typo the theme author cannot see, so the report counts it.
 */
export async function collectThemeInfo(): Promise<ThemeReportInfo> {
  const chatSettings = await readOr(null, getInstanceSettings, 'the report says that the theme in use could not be read');

  const activeThemeId = chatSettings?.themePreference?.activeThemeId ?? null;
  const colorMode = chatSettings ? chatSettings.themePreference?.colorMode ?? 'system' : null;

  let stats: ThemeReportInfo['stats'] = emptyThemeInfo().stats;
  try {
    const rawStats = getThemeStats();
    stats = {
      total: rawStats.total,
      withDarkMode: rawStats.withDarkMode,
      refused: rawStats.refused,
      errors: rawStats.errors,
    };
  } catch (error) {
    moduleLogger.debug('Failed to get theme stats', { error: getErrorMessage(error) });
  }

  let themes: ThemeListItem[] = [];
  try {
    themes = getAllThemes().map((t): ThemeListItem => {
      const icons = t.icons ?? [];
      return {
        name: t.name,
        version: t.version,
        source: t.source,
        iconOverrides: icons.length,
        unknownIconOverrides: icons.filter(icon => !isIconName(icon.name)).length,
      };
    });
  } catch (error) {
    moduleLogger.debug('Failed to get theme list', { error: getErrorMessage(error) });
  }

  return {
    activeThemeId,
    colorMode,
    stats,
    themes,
    themesWithIcons: themes.filter(t => t.iconOverrides > 0).length,
    totalIconOverrides: themes.reduce((sum, t) => sum + t.iconOverrides, 0),
    totalUnknownIconOverrides: themes.reduce((sum, t) => sum + t.unknownIconOverrides, 0),
  };
}
