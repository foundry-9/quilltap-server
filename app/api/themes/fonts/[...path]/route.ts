/**
 * Theme Font File API Route
 *
 * Serves font files from theme bundles.
 * Path format: /api/themes/fonts/bundle:{themeId}/fonts/MyFont.woff2
 *
 * Security: only a font the bundle declares is served, resolved inside the bundle.
 *
 * A theme draft's fonts share these URLs: when no installed theme of the
 * requested `?v=` answers, a draft of that id and version may
 * (`lib/themes/drafts/serve.ts`).
 */

import { NextRequest, NextResponse } from 'next/server';
import { themeRegistry } from '@/lib/themes/theme-registry';
import { initializePlugins, isPluginSystemInitialized } from '@/lib/startup/plugin-initialization';
import { logger } from '@/lib/logger';
import * as fs from 'fs/promises';
import * as path from 'path';
import { resolveInside, PathOutsideBaseError } from '@/lib/paths/resolve-inside';
import { serveStoredBytes } from '@/lib/api/serve-stored-bytes';
import { registryAnswers, serveDraftThemeFile } from '@/lib/themes/drafts/serve';

// MIME types for font files
const FONT_MIME_TYPES: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.svg': 'image/svg+xml',
};

/**
 * GET /api/themes/fonts/[...path]
 * Serves a theme bundle's declared font files
 *
 * @param request - Next.js request object
 * @param params - Route parameters containing the font path segments
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: pathSegments } = await params;

    if (!pathSegments || pathSegments.length < 2) {
      logger.warn('Invalid font path: insufficient segments', {
        context: 'GET /api/themes/fonts',
        pathSegments,
      });
      return NextResponse.json(
        { error: 'Invalid font path' },
        { status: 400 }
      );
    }

    // First segment is "bundle:<themeId>" (URL encoding may split it), rest is the font path
    let pluginName: string;
    let fontPathSegments: string[];

    // Handle "bundle:" prefix - URL encoding may split it across segments
    if (pathSegments[0] === 'bundle' && pathSegments.length >= 3) {
      pluginName = `bundle:${pathSegments[1]}`;
      fontPathSegments = pathSegments.slice(2);
    } else if (pathSegments[0].startsWith('bundle:') || pathSegments[0].startsWith('bundle%3A')) {
      pluginName = decodeURIComponent(pathSegments[0]);
      fontPathSegments = pathSegments.slice(1);
    } else {
      logger.debug('Theme font request outside a bundle', { context: 'GET /api/themes/fonts', first: pathSegments[0] });
      return NextResponse.json({ error: 'Theme not found' }, { status: 404 });
    }
    const relativeFontPath = fontPathSegments.join('/');

    // Ensure plugin/theme system is initialized
    if (!isPluginSystemInitialized()) {
      logger.debug('Plugin system not initialized, initializing now', {
        context: 'themes-fonts-GET',
      });
      await initializePlugins();
    }

    // Find the theme by plugin name
    const allThemes = themeRegistry.getAll();
    const theme = allThemes.find(t => t.pluginName === pluginName);
    const requestedVersion = request.nextUrl.searchParams.get('v');
    if (!registryAnswers(theme?.version, requestedVersion)) {
      const draft = await serveDraftThemeFile({
        themeId: pluginName.slice('bundle:'.length),
        file: relativeFontPath,
        kind: 'font',
        version: requestedVersion,
        mimeTypes: FONT_MIME_TYPES,
      });
      if (draft) return draft;
    }

    if (!theme) {
      logger.warn('Theme not found for plugin', {
        context: 'GET /api/themes/fonts',
        pluginName,
      });
      return NextResponse.json(
        { error: 'Theme not found' },
        { status: 404 }
      );
    }

    // Check if this font is registered with the theme
    const fonts = themeRegistry.getFonts(theme.id);
    const fontEntry = fonts.find(f => f.src === relativeFontPath);

    if (!fontEntry) {
      logger.warn('Font not registered with theme', {
        context: 'GET /api/themes/fonts',
        themeId: theme.id,
        relativeFontPath,
        registeredFonts: fonts.map(f => f.src),
      });
      return NextResponse.json(
        { error: 'Font not found' },
        { status: 404 }
      );
    }

    // The font must resolve inside its bundle (symlinks resolved).
    const themeRoot = theme.source === 'bundle' ? theme.bundlePath : undefined;
    if (!themeRoot) {
      logger.warn('Theme directory not found for font', {
        context: 'GET /api/themes/fonts',
        pluginName,
      });
      return NextResponse.json(
        { error: 'Font not found' },
        { status: 404 }
      );
    }
    let fontFilePath: string;
    try {
      fontFilePath = await resolveInside(themeRoot, fontEntry.src, { realpath: true });
    } catch (err) {
      if (!(err instanceof PathOutsideBaseError)) throw err;
      logger.warn('Font path outside its theme directory', {
        context: 'GET /api/themes/fonts',
        themeId: theme.id,
        src: fontEntry.src,
        reason: err.reason,
      });
      return NextResponse.json(
        { error: 'Invalid path' },
        { status: 400 }
      );
    }

    // Read the font file
    try {
      const fontBuffer = await fs.readFile(fontFilePath);

      // Determine MIME type from extension
      const ext = path.extname(fontFilePath).toLowerCase();
      const mimeType = FONT_MIME_TYPES[ext] || 'application/octet-stream';
      logger.debug('Serving theme font', { context: 'GET /api/themes/fonts', themeId: theme.id, src: fontEntry.src });
      // Same-origin `@font-face` loads need no CORS header, and ignore the
      // `attachment` disposition non-inline types receive.
      return serveStoredBytes(new Uint8Array(fontBuffer), {
        mimeType,
        filename: path.basename(fontFilePath),
        // Cache for 1 year (fonts don't change often)
        cacheControl: 'public, max-age=31536000, immutable',
      });
    } catch (readError) {
      logger.error(
        'Failed to read font file',
        {
          context: 'GET /api/themes/fonts',
          filePath: fontFilePath,
        },
        readError instanceof Error ? readError : undefined
      );
      return NextResponse.json(
        { error: 'Font file not found' },
        { status: 404 }
      );
    }
  } catch (error) {
    logger.error(
      'Failed to serve font',
      { context: 'GET /api/themes/fonts' },
      error instanceof Error ? error : undefined
    );
    return NextResponse.json(
      { error: 'Failed to serve font' },
      { status: 500 }
    );
  }
}
