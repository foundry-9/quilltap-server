/**
 * Theme API Routes (v1)
 *
 * GET  /api/v1/themes - Get list of available themes (and those refused)
 * GET  /api/v1/themes?action=registry - Browse registry themes
 * GET  /api/v1/themes?action=registry-sources - List configured registries
 * GET  /api/v1/themes?action=updates - Check for available theme updates
 * POST /api/v1/themes?action=install - Install a .qtap-theme bundle (multipart upload)
 * POST /api/v1/themes?action=install-from-url - Install a .qtap-theme bundle from URL
 * POST /api/v1/themes?action=add-source - Add a registry source
 * POST /api/v1/themes?action=remove-source - Remove a registry source
 * POST /api/v1/themes?action=refresh - Refresh all registry indexes
 * POST /api/v1/themes?action=install-registry - Install a theme from a registry
 */

import { requestUrl } from '@/lib/api/request-url';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { successResponse, badRequest, conflict, notFound, serverError, created, type ApiResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { API } from '@/lib/api/contract';
import {
  addSourceSchema,
  installFromUrlSchema,
  installRegistrySchema,
  removeSourceSchema,
} from '@/lib/api/contract/schemas/themes';
import { createContextFreeHandler, whenServerReady } from '@/lib/api/middleware';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { JsonStoreError } from '@/lib/files/json-store';
import { ThemeSourceError } from '@/lib/themes/theme-files';
import { publicErrorMessage } from '@/lib/public-error-text';
// Loaded on first use, so importing this route does not load the plugin and
// theme systems.
const getPluginInit = () => import('@/lib/startup/plugin-initialization');
const getThemeRegistry = () => import('@/lib/themes/theme-registry');
const getBundleLoader = () => import('@/lib/themes/bundle-loader');
const getRegistryClient = () => import('@/lib/themes/registry-client');

// ============================================================================
// Request bodies
// ============================================================================

/**
 * Read an action's JSON body against its schema. The answer is the parsed
 * body, or the 400 to return: unparseable JSON, or the first thing wrong
 * with it, in the schema's own words.
 */
async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<T | ApiResponse> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return badRequest('Invalid JSON body');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'Invalid request body';
    logger.debug('Refused a theme action body', { context: 'themes-api', message });
    return badRequest(message);
  }
  return parsed.data;
}

/**
 * The 500 for a failed action. A list of registries that cannot be read says
 * so in its own words, which tell the person which file to repair.
 */
function themeFailure(sentence: string, error: unknown) {
  return serverError(error instanceof JsonStoreError ? publicErrorMessage(error) : sentence);
}

async function ensureInitialized() {
  const { isPluginSystemInitialized, initializePlugins } = await getPluginInit();
  if (!isPluginSystemInitialized()) {
    logger.debug('Plugin system not initialized, initializing now', {
      context: 'themes-api',
    });
    await initializePlugins();
  }
}

/**
 * GET /api/v1/themes
 * Returns list of available themes or handles registry actions
 */
export const GET = createContextFreeHandler(async (request: Request) => {
  try {
    await ensureInitialized();

    return await dispatchAction(
      request,
      API['/api/v1/themes'].GET,
      {
        // The registry actions wait for the instance like any other route's;
        // only the plain list answers before unlock (the theme provider
        // reads it on every screen, the unlock and start-up screens included).
        registry: () => whenServerReady('GET /api/v1/themes?action=registry', () => handleGetRegistry(request)),
        'registry-sources': () => whenServerReady('GET /api/v1/themes?action=registry-sources', () => handleGetRegistrySources()),
        updates: () => whenServerReady('GET /api/v1/themes?action=updates', () => handleGetUpdates()),
      },
      () => handleGetThemes()
    );
  } catch (error) {
    logger.error(
      'Failed to get themes',
      { context: 'GET /api/v1/themes' },
      toError(error)
    );
    return themeFailure('Failed to retrieve themes', error);
  }
});

/**
 * Default GET: list installed themes
 */
async function handleGetThemes() {
  const { themeRegistry } = await getThemeRegistry();
  const themes = themeRegistry.getThemeList();
  const refused = themeRegistry.getRefused();
  const stats = themeRegistry.getStats();
  logger.debug('Listing themes', { context: 'themes-api', count: themes.length, refused: refused.length });
  return successResponse({
    themes,
    refused,
    stats: {
      total: stats.total,
      withDarkMode: stats.withDarkMode,
      refused: stats.refused,
    },
  });
}

/**
 * Register a freshly installed bundle with the running registry, so it can be
 * worn without a restart.
 */
async function hotLoadInstalledTheme(themeId: string | undefined): Promise<void> {
  const { hotLoadInstalledTheme: hotLoad } = await import('@/lib/themes/hot-load');
  await hotLoad(themeId);
}

/**
 * The answer for a failed install. A bundle that was refused or is not sound
 * is the request's fault (400; an earlier theme's refusal speaks for itself).
 * A sound bundle the server could not put in place (the disk, the index) is a
 * 500, so the command line reports it as it does the same failure offline.
 */
function installFailure(prefix: string, result: { error?: string; refused?: { message: string }; fault?: true; busy?: true }) {
  if (result.refused) return badRequest(result.refused.message);
  if (result.busy) return conflict(publicErrorMessage(result.error));
  const sentence = `${prefix}: ${publicErrorMessage(result.error)}`;
  return result.fault ? serverError(sentence) : badRequest(sentence);
}

/**
 * GET ?action=registry — browse themes from all enabled registries
 */
async function handleGetRegistry(request: Request) {
  const query = requestUrl(request).searchParams.get('q') || '';

  // searchThemes uses cached indexes (with 1-hour TTL), returning all if query is empty
  const { searchThemes } = await getRegistryClient();
  const { themes, registries } = await searchThemes(query);

  return successResponse({ themes, registries });
}

/**
 * GET ?action=registry-sources — list configured registries and unusable rows
 */
async function handleGetRegistrySources() {
  const { getSources, getUnusableSources } = await getRegistryClient();
  const [sources, unusable] = await Promise.all([getSources(), getUnusableSources()]);
  return successResponse({ sources, unusable });
}

/**
 * GET ?action=updates — check for available theme updates
 */
async function handleGetUpdates() {
  const { checkForUpdates } = await getRegistryClient();
  const updates = await checkForUpdates();
  return successResponse({ updates });
}

/**
 * POST /api/v1/themes
 * Dispatches based on ?action= query parameter
 */
export const POST = createContextFreeHandler(async (request: Request) => {
  try {
    // Installs, source changes and refreshes write the instance's themes
    // directory, so they wait until it is unlocked and started, like any
    // other write.
    return await whenServerReady('POST /api/v1/themes', async () => {
      await ensureInitialized();

      return dispatchAction(request, API['/api/v1/themes'].POST, {
        install: () => handleInstall(request),
        'install-from-url': () => handleInstallFromUrl(request),
        'add-source': () => handleAddSource(request),
        'remove-source': () => handleRemoveSource(request),
        refresh: () => handleRefresh(),
        'install-registry': () => handleInstallFromRegistryAction(request),
      });
    });
  } catch (error) {
    logger.error(
      'Failed to process theme action',
      { context: 'POST /api/v1/themes' },
      toError(error)
    );
    return themeFailure('Failed to process theme action', error);
  }
});

/**
 * Handle POST ?action=install
 * Accepts multipart form upload of a .qtap-theme file
 */
async function handleInstall(request: Request) {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('multipart/form-data')) {
    return badRequest('Expected multipart/form-data with a .qtap-theme file');
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch (err) {
    logger.warn('Failed to parse form data', {
      context: 'POST /api/v1/themes?action=install',
      error: getErrorMessage(err),
    });
    return badRequest('Failed to parse form data');
  }

  const file = formData.get('theme') as File | null;
  if (!file) {
    return badRequest('No "theme" file field in form data');
  }

  // Loaded only when a bundle is installed
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const os = await import('node:os');
  const { installThemeBundle } = await getBundleLoader();

  // Write to temp file
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-theme-upload-'));
  // The upload's filename is caller-supplied: only its last segment is kept
  // (the validator names an id-less bundle after it), never a path.
  const uploadName = path.basename(file.name || '');
  const tempFile = path.join(
    tempDir,
    uploadName && uploadName !== '.' && uploadName !== '..' ? uploadName : 'theme.qtap-theme'
  );

  try {
    const arrayBuffer = await file.arrayBuffer();
    await fs.writeFile(tempFile, Buffer.from(arrayBuffer));

    const result = await installThemeBundle(tempFile);

    if (!result.success) {
      return installFailure('Theme installation failed', result);
    }

    await hotLoadInstalledTheme(result.themeId);

    return created({
      message: 'Theme installed successfully',
      themeId: result.themeId,
      version: result.version,
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * Handle POST ?action=install-from-url
 * Accepts { url: string } in JSON body
 */
async function handleInstallFromUrl(request: Request) {
  const body = await readBody(request, installFromUrlSchema);
  if (body instanceof Response) return body;

  const { installThemeBundleFromUrl } = await getBundleLoader();
  const result = await installThemeBundleFromUrl(body.url);

  if (!result.success) {
    return installFailure('Theme installation failed', result);
  }

  await hotLoadInstalledTheme(result.themeId);

  return created({
    message: 'Theme installed successfully',
    themeId: result.themeId,
    version: result.version,
  });
}

// ============================================================================
// REGISTRY ACTION HANDLERS
// ============================================================================

/**
 * Handle POST ?action=add-source
 * Add a new registry source
 */
async function handleAddSource(request: Request) {
  const body = await readBody(request, addSourceSchema);
  if (body instanceof Response) return body;

  try {
    const { addSource } = await getRegistryClient();
    const source = await addSource({
      name: body.name || new URL(body.url).hostname,
      url: body.url,
      publicKey: body.publicKey,
    });

    return created({
      message: 'Registry source added',
      source,
    });
  } catch (error) {
    if (error instanceof JsonStoreError) throw error;
    if (error instanceof ThemeSourceError && error.code === 'NAME_TAKEN') {
      return conflict(error.message);
    }
    return badRequest(publicErrorMessage(error, 'Failed to add source'));
  }
}

/**
 * Handle POST ?action=remove-source
 * Remove a registry source by name
 */
async function handleRemoveSource(request: Request) {
  const body = await readBody(request, removeSourceSchema);
  if (body instanceof Response) return body;

  const { removeSource } = await getRegistryClient();
  const removed = await removeSource(body.name);
  if (!removed) {
    return notFound(`Registry source "${body.name}"`);
  }

  return successResponse({
    message: `Registry source "${body.name}" removed`,
    source: removed,
  });
}

/**
 * Handle POST ?action=refresh
 * Refresh all registry indexes
 */
async function handleRefresh() {
  const { refreshAllRegistries } = await getRegistryClient();
  const { themes, registries } = await refreshAllRegistries();
  return successResponse({
    message: `Refreshed registries, found ${themes.length} themes`,
    themeCount: themes.length,
    registries,
  });
}

/**
 * Handle POST ?action=install-registry
 * Install a theme from a registry
 */
async function handleInstallFromRegistryAction(request: Request) {
  const body = await readBody(request, installRegistrySchema);
  if (body instanceof Response) return body;

  const { installFromRegistry } = await getRegistryClient();
  const result = await installFromRegistry(body.themeId, body.registryUrl);

  if (!result.success) {
    return installFailure('Registry installation failed', result);
  }

  await hotLoadInstalledTheme(result.themeId);

  return created({
    message: 'Theme installed from registry',
    themeId: result.themeId,
    version: result.version,
  });
}
