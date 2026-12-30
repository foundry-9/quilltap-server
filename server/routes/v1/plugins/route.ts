/**
 * Plugins API v1 - Collection Endpoint
 *
 * GET /api/v1/plugins - List all registered plugins (each with its contract stamp, registry and load errors)
 * GET /api/v1/plugins?filter=installed - List only installed plugins
 * GET /api/v1/plugins?action=check-upgrades - Ask npm for newer versions (`upgrades`, and `failed`: plugins it could not check)
 * POST /api/v1/plugins?action=search - Search npm registry for plugins (502 when npm cannot be searched)
 * POST /api/v1/plugins?action=install - Install or upgrade a plugin (`version` exactly; else the newest installable, never older than the installed one: 409 WOULD_DOWNGRADE, or 200 `unchanged`)
 * POST /api/v1/plugins?action=uninstall - Uninstall a plugin
 * POST /api/v1/plugins?action=reload - Rescan the plugin folders and reload every plugin
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { pluginRegistry } from '@/lib/plugins/registry';
import { initializePlugins } from '@/lib/startup/plugin-initialization';
import { getPluginCapabilityErrors, getPluginLoadFailures, reloadPlugins } from '@/lib/plugins/loader';
import { installPlugin, uninstallPlugin } from '@/lib/plugins/installer';
import { checkForUpdatesWithMetadata } from '@/lib/plugins/version-checker';
import { installPluginSchema, searchPluginsSchema, uninstallPluginSchema } from '@/lib/api/contract/schemas/plugins';
import { logger } from '@/lib/logger';
import { badRequest, errorResponse, serverError, successResponse, created, type ApiResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { API } from '@/lib/api/contract';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { publicErrorMessage, withoutDiskPaths } from '@/lib/public-error-text';


// ============================================================================
// Action Handlers
// ============================================================================

/**
 * Check if a package name is a valid Quilltap plugin
 */
function isQuilltapPlugin(name: string): boolean {
  if (name.startsWith('qtap-plugin-')) return true;
  if (name.startsWith('@') && name.includes('/qtap-plugin-')) return true;
  return false;
}

const NPM_SEARCH_TIMEOUT_MS = 15_000;
const NPM_SEARCH_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Perform npm registry search
 */
async function searchNpm(searchText: string): Promise<any[]> {
  const searchUrl = new URL('https://registry.npmjs.org/-/v1/search');
  searchUrl.searchParams.set('text', searchText);
  searchUrl.searchParams.set('size', '50');

  const response = await safeFetch(searchUrl.toString(), {
    maxBytes: NPM_SEARCH_MAX_BYTES,
    timeoutMs: NPM_SEARCH_TIMEOUT_MS,
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`npm search returned HTTP ${response.status}`);
  }

  const data = response.json<{ objects?: unknown }>();
  if (data === null || typeof data !== 'object' || !Array.isArray(data.objects)) {
    throw new Error("The npm registry's answer holds no list of results");
  }

  return data.objects;
}

async function handleSearch(req: Request, context: any) {
  const body = await req.json();
  const validatedData = searchPluginsSchema.parse(body);
  // Perform multiple searches to find both scoped and unscoped plugins
  const query = validatedData.query.trim();
  const searchQueries = query
    ? [
        `qtap-plugin-${query}`,
        `@quilltap/ ${query}`,
      ]
    : [
        '@quilltap/',
        'qtap-plugin-',
      ];

  // Run searches in parallel
  const settled = await Promise.allSettled(searchQueries.map(q => searchNpm(q)));

  const results: any[][] = [];
  const failures: unknown[] = [];

  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i];
    if (outcome.status === 'fulfilled') {
      results.push(outcome.value);
    } else {
      const reason = outcome.reason;
      failures.push(reason);
      logger.warn('[Plugins v1] npm search request failed', {
        searchText: searchQueries[i],
        error: getErrorMessage(reason),
        code: reason instanceof SafeFetchError ? reason.code : undefined,
      });
    }
  }

  if (results.length === 0) {
    const allTimedOut =
      failures.length > 0 &&
      failures.every((reason) => reason instanceof SafeFetchError && reason.code === 'TIMEOUT');
    const sentence = allTimedOut
      ? `The npm registry did not answer within ${NPM_SEARCH_TIMEOUT_MS / 1000} seconds. Try again later.`
      : 'The npm registry could not be searched. Try again later.';
    return errorResponse(sentence, 502);
  }

  // Combine and deduplicate results
  const allObjects = results.flat();
  const seenNames = new Set<string>();
  const uniqueObjects = allObjects.filter(obj => {
    const name = obj.package?.name;
    if (!name || seenNames.has(name)) return false;
    seenNames.add(name);
    return true;
  });

  // Filter to only qtap-plugin-* packages and transform results
  const plugins = uniqueObjects
    .filter((obj: any) => obj.package?.name && isQuilltapPlugin(obj.package.name))
    .map((obj: any) => ({
      name: obj.package.name,
      version: obj.package.version,
      description: obj.package.description || 'No description available',
      author: typeof obj.package.author === 'string'
        ? obj.package.author
        : obj.package.author?.name || obj.package.publisher?.username || 'Unknown',
      keywords: obj.package.keywords || [],
      updated: obj.package.date || '',
      score: obj.score?.final || 0,
      links: obj.package.links,
    }));

  logger.debug('[Plugins v1] npm search complete', {
    answered: results.length,
    failed: failures.length,
    found: plugins.length,
  });

  return successResponse({
    results: plugins,
    count: plugins.length,
  });
}

async function handleInstall(req: Request, context: any) {
  const body = await req.json();
  const validatedData = installPluginSchema.parse(body);

  logger.info('[Plugins v1] POST install', {
    userId: context.user.id,
    packageName: validatedData.packageName,
    version: validatedData.version,
  });

  // The staged install: the requested version (else the newest this Quilltap
  // can install, refused when older than the installed one), swapped in only
  // once it has loaded. It reloads the plugins itself (registries, the
  // built-in prompts, the job child).
  const result = await installPlugin(validatedData.packageName, { version: validatedData.version });

  if (!result.success && result.code === 'WOULD_DOWNGRADE') {
    // An install with no version that would go backwards is refused (#576).
    logger.warn('[Plugins v1] Plugin install refused: it would downgrade', {
      userId: context.user.id,
      packageName: validatedData.packageName,
      installedVersion: result.installedVersion,
      newestVersion: result.version,
    });
    return errorResponse(result.error || 'Install refused: it would downgrade the plugin', 409, {
      details: {
        code: result.code,
        installedVersion: result.installedVersion,
        newestVersion: result.version,
      },
    });
  }

  if (!result.success) {
    logger.warn('[Plugins v1] Plugin install failed', {
      userId: context.user.id,
      packageName: validatedData.packageName,
      error: result.error,
    });
    return badRequest(publicErrorMessage(result.error || 'Failed to install plugin'));
  }

  if (result.unchanged) {
    logger.info('[Plugins v1] Plugin already at the newest installable version; nothing installed', {
      userId: context.user.id,
      packageName: validatedData.packageName,
      version: result.version,
    });
    return successResponse({
      success: true,
      unchanged: true,
      message: result.message,
      plugin: {
        name: validatedData.packageName,
        version: result.version,
      },
    });
  }

  logger.info('[Plugins v1] Plugin installed successfully', {
    userId: context.user.id,
    packageName: validatedData.packageName,
    version: result.version,
  });

  return created({
    success: true,
    message: 'Plugin installed successfully',
    plugin: {
      name: result.manifest?.name,
      version: result.version,
      manifest: result.manifest,
    },
  });
}

async function handleUninstall(req: Request, context: any) {
  const body = await req.json();
  const validatedData = uninstallPluginSchema.parse(body);

  logger.info('[Plugins v1] POST uninstall', {
    userId: context.user.id,
    packageName: validatedData.packageName,
  });

  // Call the actual uninstall function
  const result = await uninstallPlugin(validatedData.packageName);

  if (!result.success) {
    logger.warn('[Plugins v1] Plugin uninstall failed', {
      userId: context.user.id,
      packageName: validatedData.packageName,
      error: result.error,
    });
    return badRequest(publicErrorMessage(result.error || 'Failed to uninstall plugin'));
  }

  logger.info('[Plugins v1] Plugin uninstalled successfully', {
    userId: context.user.id,
    packageName: validatedData.packageName,
  });

  // Reload the plugins (registries, the built-in prompts, the job child)
  const reload = await reloadPlugins();

  if (reload.kind !== 'loaded') {
    logger.warn(
      '[Plugins v1] Plugin files removed, but the plugins could not be reloaded; it stops running at the next load',
      {
        packageName: validatedData.packageName,
        kind: reload.kind,
        reloadErrors: reload.errors.map((e) => e.error),
      },
    );
    return Response.json(
      {
        success: true,
        pending: true,
        message:
          "The plugin's files are removed, but the plugins could not be reloaded just now. It stops running at the next load.",
      },
      { status: 202 },
    );
  }

  return successResponse({
    success: true,
    message: 'Plugin uninstalled successfully',
  });
}

/**
 * Rescan the plugin folders and reload every plugin (`reloadPlugins()`): the
 * registries, the built-in prompts and the job child. `quilltap plugins link`
 * and `unlink` call it so a development plugin loads without a restart.
 * Answers the reload's stats and load errors, and every registered plugin's
 * name, version, source and switch, so the caller can tell whether its plugin
 * loaded.
 */
async function handleReload(context: RequestContext) {
  logger.info('[Plugins v1] POST reload', { userId: context.user.id });
  const result = await reloadPlugins();
  const ok = result.kind === 'loaded' || (result.kind === 'themesOnly' && result.errors.length === 0);
  const state = pluginRegistry.exportState();
  const capabilityErrors = getPluginCapabilityErrors();
  logger.debug('[Plugins v1] Plugins reloaded on request', {
    success: ok,
    kind: result.kind,
    plugins: state.plugins.length,
    errors: result.errors.length,
  });
  return successResponse({
    success: ok,
    kind: result.kind,
    stats: result.stats,
    errors: result.errors.map((e) => ({ ...e, error: withoutDiskPaths(e.error) })),
    plugins: state.plugins.map((plugin) => ({
      name: plugin.name,
      version: plugin.version,
      source: plugin.source,
      enabled: plugin.enabled,
      registryErrors: capabilityErrors.get(plugin.name) ?? [],
    })),
  });
}

/**
 * Check for available plugin upgrades with enhanced metadata
 * GET /api/v1/plugins?action=check-upgrades
 *
 * `failed` lists the plugins npm could not be asked about, each with the
 * reason, so the Upgrades view and `quilltap plugins check` never take one
 * for a plugin with nothing newer (#587). A check that could not run at all
 * is a 500.
 */
async function handleCheckUpgrades(context: any) {
  try {
    logger.info('[Plugins v1] GET check-upgrades', {
      userId: context.user.id,
    });

    const { upgrades, failed } = await checkForUpdatesWithMetadata();

    logger.info('[Plugins v1] Upgrade check complete', {
      userId: context.user.id,
      upgradesAvailable: upgrades.length,
      breakingUpgrades: upgrades.filter(u => !u.isNonBreaking).length,
      checkFailed: failed.map((f) => f.packageName),
    });

    return successResponse({
      upgrades,
      failed,
      lastChecked: new Date().toISOString(),
      count: upgrades.length,
    });
  } catch (error) {
    logger.error(
      '[Plugins v1] Error checking for upgrades',
      { userId: context.user.id },
      toError(error)
    );
    return serverError('Failed to check for plugin upgrades');
  }
}

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req: Request, context) =>
  dispatchAction(
    req,
    API['/api/v1/plugins'].GET,
    { 'check-upgrades': () => handleCheckUpgrades(context) },
    () => handleListPlugins(req, context)
  )
);

async function handleListPlugins(req: Request, context: RequestContext): Promise<ApiResponse> {
  try {
    // Ensure plugin system is initialized before accessing registry
    // This handles cases where the API is called before startup initialization completes
    // or when hot-reloading resets module state in development
    if (!pluginRegistry.isInitialized()) {
      await initializePlugins();
    }

    const filter = requestUrl(req).searchParams.get('filter');

    // Get all plugins from registry
    const state = pluginRegistry.exportState();
    // A capability registry's error against a loaded plugin (a tool refused
    // for a reserved name) goes on that plugin's card.
    const capabilityErrors = getPluginCapabilityErrors();
    // A switched-on plugin whose module failed to load (or lacked an export
    // its capabilities need) is registered but provides nothing: why, so a
    // caller can tell it from one that loaded (`quilltap plugins ls`).
    const loadFailures = getPluginLoadFailures();
    const plugins = state.plugins.map((plugin) => ({
      ...plugin,
      registryErrors: capabilityErrors.get(plugin.name) ?? [],
      loadErrors: (loadFailures.get(plugin.name) ?? []).map((text) => withoutDiskPaths(text)),
    }));
    logger.debug('[Plugins v1] Listing plugins', {
      plugins: plugins.length,
      refused: state.errors.length,
      failedToLoad: plugins.filter((p) => p.loadErrors.length > 0).map((p) => p.name),
      filter,
    });

    // Apply filter
    let filteredPlugins = plugins;
    if (filter === 'installed') {
      filteredPlugins = plugins.filter((p: any) => p.enabled);
    }

    return successResponse({
      plugins: filteredPlugins,
      stats: state.stats,
      errors: state.errors.map((e) => ({ ...e, error: withoutDiskPaths(e.error) })),
      count: filteredPlugins.length,
    });
  } catch (error) {
    logger.error(
      '[Plugins v1] Error listing plugins',
      { userId: context.user.id },
      toError(error)
    );
    return serverError('Failed to fetch plugins');
  }
}

// ============================================================================
// POST Handler
// ============================================================================

export const POST = createContextHandler(async (req: Request, context) =>
  dispatchAction(req, API['/api/v1/plugins'].POST, {
    search: () => handleSearch(req, context),
    install: () => handleInstall(req, context),
    uninstall: () => handleUninstall(req, context),
    reload: () => handleReload(context),
  })
);
