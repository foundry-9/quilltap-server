/**
 * Theme Bundle Loader
 *
 * Handles validation, installation, uninstallation, and loading of
 * .qtap-theme bundles (logic-free zip archives: theme.json, tokens.json,
 * custom CSS, fonts and images). Only version 2 bundles load; a bundle made
 * for an earlier Quilltap is refused at install and recorded, not registered,
 * when found among the installed themes (lib/themes/refused.ts).
 *
 * @module themes/bundle-loader
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { logger } from '@/lib/logger';
import { JsonStoreError } from '@/lib/files/json-store';
import { createStagedSwap, type RecoverInterruptedOutcome } from '@/lib/files/staged-swap';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { getThemesDir } from '@/lib/paths';
import { resolveInside } from '@/lib/paths/resolve-inside';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';
import { processSingleton } from '@/lib/utils/process-singleton';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { loadThemeFromDir } from './theme-bundle';
import {
  MAX_BUNDLE_SIZE,
  packThemeDirectory,
} from './bundle-archive';
import type { CompiledTheme } from './engine';
import { type RefusedTheme } from './refused';
import { refusalForManifest } from './refused';
import {
  installThemeBundleIntoDir,
  placeThemeFolderInDir,
  themeEntryFromDisk,
  themeIndexStore,
  uninstallThemeFromDir,
  type ThemeInstallSource,
} from './theme-files';
import {
  type QtapThemeManifest,
  type ThemeBundleIndex,
  type ThemeBundleIndexEntry,
  ThemeBundleIndexSchema,
  safeValidateQtapThemeManifest,
} from './types';

const bundleLogger = logger.child({ module: 'theme-bundle-loader' });
const recoveryState = processSingleton('themes.swap-recovery', () => ({ ran: false })) as {
  ran: boolean;
  /** The recovery under way, shared by every caller that arrives while it runs. */
  running?: Promise<RecoverInterruptedOutcome>;
};

export { validateThemeBundle, validateThemeDirectory, type ValidationResult } from './bundle-archive';
export type { ThemeInstallSource } from './theme-files';

// ============================================================================
// TYPES
// ============================================================================

export interface InstallResult {
  success: boolean;
  themeId?: string;
  version?: string;
  installPath?: string;
  error?: string;
  /** Set when the bundle was refused as made for an earlier Quilltap. */
  refused?: RefusedTheme;
  /** Set when the bundle was sound and the install itself could not be completed: the server's failure, not the request's. */
  fault?: true;
  /** Set when another process is currently installing or removing this theme. */
  busy?: true;
}

export interface UninstallResult {
  success: boolean;
  themeId: string;
  error?: string;
  /** Set when another process is currently installing or removing this theme. */
  busy?: true;
}

/** A loaded bundle, validated and compiled by the theme engine. */
export interface LoadedBundleTheme {
  manifest: QtapThemeManifest;
  compiled: CompiledTheme;
  installPath: string;
  indexEntry: ThemeBundleIndexEntry;
}

/** What a directory of bundles held: themes that load, and themes refused. */
export interface LoadedBundleSet {
  loaded: LoadedBundleTheme[];
  refused: RefusedTheme[];
}

// ============================================================================
// RESTORE & INTERRUPTED-SWAP RECOVERY
// ============================================================================

/**
 * Place a restored theme folder into the instance's themes folder via staged
 * swap, so files that only the replaced copy had are never left behind.
 */
export async function placeRestoredThemeFolder(sourceDir: string, dirName: string): Promise<void> {
  await placeThemeFolderInDir(getThemesDir(), sourceDir, dirName);
}

/**
 * After a restore copied these theme folders: take each one's entry from the
 * archive's index, and leave every other entry alone, in one index update.
 * Writes nothing when `copiedFolders` is empty.
 */
export async function mergeRestoredThemesIntoIndex(
  archiveThemesDir: string,
  copiedFolders: string[],
): Promise<void> {
  if (copiedFolders.length === 0) return;

  const archiveEntries = new Map<string, ThemeBundleIndexEntry>();
  try {
    const raw = await fs.readFile(path.join(archiveThemesDir, 'themes-index.json'), 'utf-8');
    const parsed = ThemeBundleIndexSchema.safeParse(parseJsonOr(raw, null));
    if (parsed.success) {
      for (const entry of parsed.data.themes) {
        archiveEntries.set(entry.id, entry);
      }
    } else {
      bundleLogger.warn('The backup\'s theme index is not one; restored themes are recorded as installed from a file', {
        copied: copiedFolders.length,
      });
    }
  } catch (err) {
    // Missing or unreadable archive index: fall back to themeEntryFromDisk per copied theme.
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    bundleLogger[missing ? 'debug' : 'warn'](
      'The backup carries no readable theme index; restored themes are recorded as installed from a file',
      { copied: copiedFolders.length, error: getErrorMessage(err) },
    );
  }

  const incoming = new Map<string, ThemeBundleIndexEntry>();
  const themesDir = getThemesDir();
  for (const folder of copiedFolders) {
    let id = folder;
    let version = 'unknown';
    try {
      const rawManifest = await fs.readFile(path.join(themesDir, folder, 'theme.json'), 'utf-8');
      const manifest = parseJsonOr<Record<string, unknown> | null>(rawManifest, null);
      if (manifest && typeof manifest.id === 'string' && manifest.id.length > 0) id = manifest.id;
      if (manifest && typeof manifest.version === 'string' && manifest.version.length > 0) version = manifest.version;
    } catch {
      bundleLogger.debug('Could not read theme.json for restored theme folder; using folder name', { folder });
    }
    incoming.set(id, archiveEntries.get(id) ?? themeEntryFromDisk(id, version));
  }

  const total = await themeIndexStore(themesDir).update((index) => {
    const merged = index.themes.filter((t) => !incoming.has(t.id));
    merged.push(...incoming.values());
    return { next: { ...index, themes: merged }, result: merged.length };
  });
  bundleLogger.debug('Merged restored themes into themes-index.json', {
    restored: incoming.size,
    total,
  });
}

/**
 * Once per process (outside the job child), recover any theme install or
 * uninstall interrupted mid-swap and reconcile each restored folder's version
 * in `themes-index.json`. If any folder was skipped because another process
 * held its lock, the flag stays unset so the next call tries again.
 *
 * One recovery runs at a time: callers that arrive while it runs (the plugin
 * load, and every install and uninstall) share its promise.
 */
export function recoverInterruptedThemeInstalls(): Promise<RecoverInterruptedOutcome> {
  if (isJobChild() || recoveryState.ran) {
    return Promise.resolve({ restored: [], stagingRemoved: [], skippedHeld: [], failed: [] });
  }
  if (!recoveryState.running) {
    const run = runThemeSwapRecovery().finally(() => {
      if (recoveryState.running === run) recoveryState.running = undefined;
    });
    recoveryState.running = run;
  }
  return recoveryState.running;
}

/**
 * Recovery before an install or uninstall. A recovery that fails is logged
 * and tried again by the next call; it never stops the install or uninstall
 * of another theme.
 */
async function recoverBeforeThemeChange(): Promise<void> {
  try {
    await recoverInterruptedThemeInstalls();
  } catch (error) {
    bundleLogger.warn('Could not recover interrupted theme installs; carrying on', {
      error: getErrorMessage(error),
    });
  }
}

async function runThemeSwapRecovery(): Promise<RecoverInterruptedOutcome> {
  const themesDir = getThemesDir();
  const outcome = await createStagedSwap('themes', () => themesDir).recoverInterrupted();
  if (outcome.skippedHeld.length === 0) {
    recoveryState.ran = true;
  }

  if (outcome.restored.length > 0) {
    const restoredInfo = new Map<string, { id: string; version: string }>();
    for (const dirName of outcome.restored) {
      let id = dirName;
      let version = 'unknown';
      try {
        const raw = await fs.readFile(path.join(themesDir, dirName, 'theme.json'), 'utf-8');
        const manifest = parseJsonOr<Record<string, unknown> | null>(raw, null);
        if (manifest && typeof manifest.id === 'string' && manifest.id.length > 0) id = manifest.id;
        if (manifest && typeof manifest.version === 'string' && manifest.version.length > 0) version = manifest.version;
      } catch {
        bundleLogger.debug('Could not read theme.json for recovered theme folder; using folder name', { dirName });
      }
      restoredInfo.set(id, { id, version });
    }

    try {
      await themeIndexStore(themesDir).update((index) => {
        const seen = new Set<string>();
        const updated = index.themes.map((entry) => {
          const info = restoredInfo.get(entry.id);
          if (!info) return entry;
          seen.add(entry.id);
          return { ...entry, version: info.version };
        });
        for (const [id, info] of restoredInfo) {
          if (!seen.has(id)) {
            updated.push(themeEntryFromDisk(id, info.version));
          }
        }
        return { next: { ...index, themes: updated }, result: undefined };
      });
    } catch (err) {
      bundleLogger.warn('Could not reconcile themes-index.json after recovering interrupted theme swaps', {
        restored: outcome.restored,
        error: getErrorMessage(err),
      });
    }
  }

  return outcome;
}

/** Reset the once-per-process theme swap recovery flag (tests only). */
export function resetThemeSwapRecoveryForTest(): void {
  recoveryState.ran = false;
  recoveryState.running = undefined;
}

// ============================================================================
// INSTALLATION
// ============================================================================

/**
 * Install a .qtap-theme bundle from a local file path.
 */
export async function installThemeBundle(
  zipPath: string,
  source: ThemeInstallSource = { kind: 'file' },
): Promise<InstallResult> {
  bundleLogger.info('Installing theme bundle', { zipPath, source: source.kind });
  await recoverBeforeThemeChange();

  const result = await installThemeBundleIntoDir(getThemesDir(), zipPath, source);
  if (!result.ok) {
    if (result.error) {
      bundleLogger.error('Failed to install theme bundle', { zipPath, error: result.error });
      return {
        success: false,
        error: result.error,
        ...(result.fault ? { fault: true as const } : {}),
        ...(result.busy ? { busy: true as const } : {}),
      };
    }
    const errorMsg = result.validation.errors.join('; ');
    bundleLogger.error('Theme bundle validation failed', { zipPath, errors: result.validation.errors });
    return {
      success: false,
      error: errorMsg,
      ...(result.validation.refused ? { refused: result.validation.refused } : {}),
    };
  }

  bundleLogger.info('Theme bundle installed successfully', {
    themeId: result.manifest.id,
    version: result.manifest.version,
    installPath: result.installPath,
  });

  return {
    success: true,
    themeId: result.manifest.id,
    version: result.manifest.version,
    installPath: result.installPath,
  };
}

/**
 * Install a .qtap-theme bundle from a URL
 */
export async function installThemeBundleFromUrl(url: string): Promise<InstallResult> {
  bundleLogger.info('Installing theme bundle from URL', { url });

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-theme-download-'));
  const tempFile = path.join(tempDir, 'theme.qtap-theme');

  try {
    // Download the file (public destinations only, body capped while streaming)
    let response;
    try {
      response = await safeFetch(url, { maxBytes: MAX_BUNDLE_SIZE, timeoutMs: 60_000 });
    } catch (err) {
      if (err instanceof SafeFetchError && err.code === 'TOO_LARGE') {
        return { success: false, error: `Bundle exceeds maximum size of ${MAX_BUNDLE_SIZE / 1024 / 1024}MB` };
      }
      throw err;
    }
    if (!response.ok) {
      return { success: false, error: `Download failed: HTTP ${response.status}` };
    }

    await fs.writeFile(tempFile, response.body);

    // Install from local file with URL provenance in one index write
    return await installThemeBundle(tempFile, { kind: 'url', url });
  } catch (err) {
    const errorMsg = getErrorMessage(err);
    bundleLogger.error('Failed to install theme from URL', { url, error: errorMsg });
    return { success: false, error: errorMsg };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

// ============================================================================
// UNINSTALLATION
// ============================================================================

/**
 * Uninstall a theme bundle
 */
export async function uninstallThemeBundle(themeId: string): Promise<UninstallResult> {
  bundleLogger.info('Uninstalling theme bundle', { themeId });
  await recoverBeforeThemeChange();

  try {
    const themesDir = getThemesDir();
    const installPath = await resolveInside(themesDir, themeId, { realpath: true });
    // One segment directly under the themes directory, never a nested path.
    // resolveInside returns the lexical path, so compare it with the lexical base.
    if (path.dirname(installPath) !== path.resolve(themesDir)) {
      return { success: false, themeId, error: 'Theme not found' };
    }

    const result = await uninstallThemeFromDir(themesDir, themeId);
    if (!result.ok) {
      if (!result.notFound) {
        bundleLogger.error('Failed to uninstall theme bundle', { themeId, error: result.error });
      }
      return {
        success: false,
        themeId,
        error: result.error,
        ...(result.busy ? { busy: true as const } : {}),
      };
    }

    bundleLogger.info('Theme bundle uninstalled successfully', { themeId });
    return { success: true, themeId };
  } catch (err) {
    const errorMsg = getErrorMessage(err);
    bundleLogger.error('Failed to uninstall theme bundle', { themeId, error: errorMsg });
    return { success: false, themeId, error: errorMsg };
  }
}

// ============================================================================
// LOADING
// ============================================================================

/**
 * Load every bundle directory under `dir`. A bundle made for an earlier
 * Quilltap is returned as refused, never loaded; an invalid one is logged and
 * skipped.
 */
async function loadBundlesFromDir(
  dir: string,
  entryFor: (id: string, version: string) => ThemeBundleIndexEntry,
  label: string
): Promise<LoadedBundleSet> {
  const set: LoadedBundleSet = { loaded: [], refused: [] };

  let entries: string[];
  try {
    const dirEntries = await fs.readdir(dir, { withFileTypes: true });
    entries = dirEntries
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name);
  } catch (err) {
    bundleLogger.debug(`No ${label} directory to read`, { dir, error: getErrorMessage(err) });
    return set;
  }

  for (const themeDir of entries) {
    const themePath = path.join(dir, themeDir);
    try {
      let manifestData: string;
      try {
        manifestData = await fs.readFile(await resolveInside(themePath, 'theme.json', { realpath: true }), 'utf-8');
      } catch {
        bundleLogger.debug(`Skipping ${label} directory without theme.json`, { themeDir });
        continue;
      }
      const manifestJson: unknown = JSON.parse(manifestData);

      const refused = refusalForManifest(manifestJson, themeDir);
      if (refused) {
        bundleLogger.warn(`Refusing ${label} made for an earlier Quilltap`, { themeDir, themeId: refused.id, version: refused.version });
        // Keyed by its directory, which is what uninstall removes.
        set.refused.push({ ...refused, id: themeDir });
        continue;
      }

      const manifestResult = safeValidateQtapThemeManifest(manifestJson);
      if (!manifestResult.success) {
        bundleLogger.warn(`Invalid theme.json in ${label}`, {
          themeDir,
          errors: manifestResult.errors.issues.map(e => `${e.path.join('.')}: ${e.message}`),
        });
        continue;
      }

      const { document, compiled } = await loadThemeFromDir(themePath, manifestJson);
      set.loaded.push({
        manifest: document.manifest,
        compiled,
        installPath: themePath,
        indexEntry: entryFor(document.manifest.id, document.manifest.version),
      });
      bundleLogger.debug(`Loaded ${label}`, { themeId: document.manifest.id, version: document.manifest.version });
    } catch (err) {
      bundleLogger.warn(`Failed to load ${label}`, { themeDir, error: getErrorMessage(err) });
    }
  }

  bundleLogger.info(`${label[0].toUpperCase()}${label.slice(1)}s loaded`, { dir, count: set.loaded.length, refused: set.refused.length });
  return set;
}

/** Load all installed theme bundles (the data directory's themes). */
export async function loadInstalledBundles(): Promise<LoadedBundleSet> {
  const themesDir = getThemesDir();
  let index: ThemeBundleIndex = { version: 1, themes: [] };
  try {
    index = await themeIndexStore(themesDir).read();
  } catch (err) {
    if (err instanceof JsonStoreError) {
      bundleLogger.warn('Installed theme index could not be read; loading installed theme folders from disk', {
        code: err.code,
        error: err.message,
      });
    } else {
      bundleLogger.warn('Could not read installed theme index; loading installed theme folders from disk', {
        error: getErrorMessage(err),
      });
    }
  }
  return loadBundlesFromDir(
    themesDir,
    (id, version) => index.themes.find(t => t.id === id) ?? themeEntryFromDisk(id, version),
    'installed theme bundle'
  );
}

/** Load the themes shipped with the app from `dir`. */
export async function loadBundledThemesFromDir(dir: string): Promise<LoadedBundleSet> {
  return loadBundlesFromDir(dir, themeEntryFromDisk, 'bundled theme');
}

/**
 * Export an installed theme: the bundle exactly as installed (theme.json,
 * tokens.json, custom CSS, assets), zipped. Symbolic links are not followed.
 */
export async function exportThemeAsBundle(themeId: string, installPath: string, outputPath: string): Promise<void> {
  bundleLogger.info('Exporting theme as bundle', { themeId, outputPath });
  await packThemeDirectory(installPath, outputPath);
  bundleLogger.info('Theme exported', { themeId, outputPath });
}
