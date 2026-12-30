/**
 * Theme Item API Routes (v1)
 *
 * GET    /api/v1/themes/:themeId              - Get theme metadata
 * GET    /api/v1/themes/:themeId?action=tokens - What the client needs to apply a theme
 * GET    /api/v1/themes/:themeId?action=export - Export theme as .qtap-theme download
 * DELETE /api/v1/themes/:themeId              - Uninstall a bundle theme (or a refused one)
 */

import { themeRegistry } from '@/lib/themes/theme-registry';
import { publishRealtime } from '@/lib/realtime/bus';
import { initializePlugins, isPluginSystemInitialized } from '@/lib/startup/plugin-initialization';
import { logger } from '@/lib/logger';
import { buildContentDisposition } from '@/lib/api/content-disposition';
import { successResponse, notFound, badRequest, conflict, serverError, messageResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { uninstallThemeBundle, exportThemeAsBundle } from '@/lib/themes/bundle-loader';
import { compiledThemeCss } from '@/lib/themes/engine/compile';
import { getThemesDir } from '@/lib/paths';
import { resolveInside } from '@/lib/paths/resolve-inside';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { API } from '@/lib/api/contract';
import { createContextFreeHandler, whenServerReady } from '@/lib/api/middleware';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';


async function ensureInitialized() {
  if (!isPluginSystemInitialized()) {
    logger.debug('Plugin system not initialized, initializing now', {
      context: 'theme-item-api',
    });
    await initializePlugins();
  }
}

/**
 * Handle GET ?action=tokens
 * Returns what the client needs to apply a theme: its compiled CSS (font
 * faces, tokens, icons, scoped custom CSS, built and validated server-side),
 * its choices, the app-owned features it switches on, and its fonts, icons,
 * subsystem overrides and preview images. The default theme's CSS is empty:
 * the app's own stylesheet is the default.
 */
async function handleGetTokens(themeId: string): Promise<Response> {
  const theme = themeRegistry.get(themeId);
  if (!theme) {
    return notFound('Theme');
  }

  const fonts = themeRegistry.getFonts(themeId).map(font => ({
    family: font.family,
    src: `/api/themes/fonts/${font.pluginName}/${font.src}`,
    weight: font.weight,
    style: font.style,
    display: font.display,
  }));

  // Icon overrides resolve through the assets route (not the fonts route).
  // The query names the theme's version, which the assets route answers with
  // `Cache-Control: immutable`: the browser keeps a glyph for as long as the
  // theme is at that version. Without it each use is checked. The compiled
  // override rules (iconOverrides, lib/themes/engine/compile.ts) carry the same
  // ?v= query.
  const iconVersion = encodeURIComponent(theme.version || '0');
  const icons = themeRegistry.getIcons(themeId).map(icon => ({
    name: icon.name,
    src: `/api/themes/assets/${icon.pluginName}/${icon.src}?v=${iconVersion}`,
  }));

  logger.debug('Serving theme', {
    context: 'theme-item-api',
    themeId,
    choices: theme.compiled?.choices,
    features: theme.compiled?.features,
  });
  return successResponse({
    css: theme.compiled ? compiledThemeCss(theme.compiled) : '',
    choices: theme.compiled?.choices ?? {},
    features: theme.compiled?.features ?? { pageBackground: false, focusRing: false, scrollbar: false },
    fonts,
    icons,
    subsystems: theme.subsystems || undefined,
    images: themeRegistry.getImages(themeId),
  });
}

/**
 * Handle GET ?action=export
 * Export a bundle theme as a .qtap-theme download
 */
async function handleExport(themeId: string): Promise<Response> {
  const theme = themeRegistry.get(themeId);
  if (!theme) {
    return notFound('Theme');
  }
  if (!theme.bundlePath) {
    return badRequest(`Theme "${theme.name}" is built in and has no bundle to export.`);
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-theme-export-'));
  const outputPath = path.join(tempDir, `${themeId}.qtap-theme`);

  try {
    await exportThemeAsBundle(themeId, theme.bundlePath, outputPath);
    const fileBuffer = await fs.readFile(outputPath);
    logger.debug('Exported theme bundle', { context: 'theme-item-api', themeId, bytes: fileBuffer.length });
    return new Response(new Uint8Array(fileBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': buildContentDisposition(`${themeId}.qtap-theme`, 'attachment'),
        'Content-Length': fileBuffer.length.toString(),
      },
    });
  } catch (error) {
    logger.error('Failed to export theme', {
      context: 'GET /api/v1/themes/[themeId]?action=export',
      themeId,
    }, toError(error));
    return serverError('Failed to export theme');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * Default GET handler (no action specified)
 * Returns theme metadata
 */
async function handleDefaultGet(themeId: string): Promise<Response> {
  if (!themeRegistry.has(themeId)) {
    return notFound('Theme');
  }

  const themes = themeRegistry.getThemeList();
  const theme = themes.find(t => t.id === themeId);

  if (!theme) {
    return notFound('Theme');
  }

  return successResponse({ theme });
}

export const GET = createContextFreeHandler(async (
  request: Request,
  { params }: { params: Promise<{ themeId: string }> }
) => {
  try {
    await ensureInitialized();
    const { themeId } = await params;

    return await dispatchAction(
      request,
      API['/api/v1/themes/[themeId]'].GET,
      {
        // `tokens` and the default answer before unlock (the theme provider
        // reads them on every screen); an export waits for the instance.
        tokens: () => handleGetTokens(themeId),
        export: () => whenServerReady('GET /api/v1/themes/[themeId]?action=export', () => handleExport(themeId)),
      },
      () => handleDefaultGet(themeId)
    );
  } catch (error) {
    logger.error(
      'Failed to get theme',
      { context: 'GET /api/v1/themes/[themeId]' },
      toError(error)
    );
    return serverError('Failed to retrieve theme');
  }
});

/**
 * DELETE /api/v1/themes/:themeId
 * Uninstall a bundle theme (refuses to delete plugin or default themes)
 */
export const DELETE = createContextFreeHandler(async (
  request: Request,
  { params }: { params: Promise<{ themeId: string }> }
) => {
  try {
    // An uninstall writes the instance's themes directory, so it waits until
    // the instance is unlocked and started, like any other write.
    return await whenServerReady('DELETE /api/v1/themes/[themeId]', async () => {
      await ensureInitialized();
      const { themeId } = await params;

      // No actions on DELETE: an unknown `?action=` is a 400, never an uninstall.
      return handleUninstall(themeId);
    });
  } catch (error) {
    logger.error(
      'Failed to delete theme',
      { context: 'DELETE /api/v1/themes/[themeId]' },
      toError(error)
    );
    return serverError('Failed to uninstall theme');
  }
});

/**
 * Whether `themeId` names a direct child folder of the themes directory,
 * letter for letter. The name is looked for in the folder's own listing: on a
 * disk that ignores case a `stat` of `MOSS` finds `moss`, and the folder
 * would go while the index and the live registry kept the theme. Only a
 * missing themes directory is "not there"; one that cannot be read throws.
 */
async function themeFolderExistsOnDisk(themeId: string): Promise<boolean> {
  if (!themeId || themeId.startsWith('.')) return false;
  const themesDir = getThemesDir();
  let names: string[];
  try {
    names = await fs.readdir(themesDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    logger.warn('Could not read the themes directory to look for a theme folder', {
      context: 'DELETE /api/v1/themes/[themeId]',
      themeId,
      error: getErrorMessage(error),
    });
    throw error;
  }
  if (!names.includes(themeId)) return false;
  const folderPath = await resolveInside(themesDir, themeId, { realpath: true });
  if (path.dirname(folderPath) !== path.resolve(themesDir)) return false;
  return (await fs.stat(folderPath)).isDirectory();
}

/** Uninstall a bundle theme, a refused one, or a folder on disk not yet in the registry. */
async function handleUninstall(themeId: string): Promise<Response> {
  const theme = themeRegistry.get(themeId);
  const refused = theme ? null : themeRegistry.getRefusedTheme(themeId);
  if (!theme && !refused && !(await themeFolderExistsOnDisk(themeId))) {
    return notFound('Theme');
  }
  const name = theme?.name ?? refused?.name ?? themeId;

  if (theme && theme.source !== 'bundle') {
    return badRequest(
      `Cannot uninstall ${theme.source} theme "${theme.name}". Only bundle themes can be uninstalled.`
    );
  }

  logger.info('Uninstalling bundle theme', {
    context: 'DELETE /api/v1/themes/[themeId]',
    themeId,
    refused: !!refused,
    unregisteredOnDisk: !theme && !refused,
  });

  const result = await uninstallThemeBundle(themeId);
  if (!result.success) {
    if (result.busy) {
      return conflict(publicErrorMessage(result.error));
    }
    return serverError(`Failed to uninstall theme: ${publicErrorMessage(result.error)}`);
  }

  if (refused) {
    themeRegistry.forgetRefused(themeId);
    publishRealtime('themes', themeId);
    return messageResponse(`Theme "${name}" uninstalled successfully`);
  }

  if (theme) {
    // Hot-unload from registry
    themeRegistry.unregisterTheme(themeId);
  }
  // Tell open tabs the theme list changed, as an install does: Browse Themes
  // marks what is installed, in this window and any other.
  publishRealtime('themes', themeId);

  return messageResponse(`Theme "${name}" uninstalled successfully`);
}
