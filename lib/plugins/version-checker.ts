/**
 * Plugin Version Checker
 *
 * Checks npm registry for available updates to installed plugins.
 * Uses semver to determine if updates are breaking (major) or non-breaking (minor/patch),
 * and judges each published version by the contract stamp its `package.json`
 * carries in the registry's packument (`assessContract`), so only a version
 * this Quilltap can run is offered. The check only reads: it never installs
 * anything. Startup runs it once to say that updates exist; the user installs
 * from Settings > Plugins.
 */

import { logger } from '@/lib/logger';
import { parseVersion, isPrerelease } from '@/lib/utils/semver';
import { CONTRACT_VERSION, SDK_VERSION } from '@quilltap/plugin-sdk';
import { getInstalledPlugins } from './installer';
import { getPublishedVersions } from './registry-client';
import { chooseInstallableVersion, type PublishedVersion, type RefusedVersion } from './published-versions';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

// ============================================================================
// TYPES
// ============================================================================

export interface PluginUpdateInfo {
  /** npm package name */
  packageName: string;
  /** Currently installed version */
  currentVersion: string;
  /**
   * The version offered: the newest this Quilltap can run, or, when none
   * newer than the installed one can run, the newest published (shown, not
   * offered).
   */
  latestVersion: string;
  /** True if update is minor/patch (non-breaking per semver) */
  isNonBreaking: boolean;
  /**
   * Set when `latestVersion` was built for a newer plugin contract or SDK than
   * this Quilltap provides: what it needs. Such a version is shown, not
   * installed.
   */
  needsQuilltapVersion?: string;
  /**
   * Set when `latestVersion` was built for an older plugin contract (no stamp,
   * or a lower contract): the refusal message. Shown, not installed.
   */
  builtForOlderContract?: string;
  /**
   * A version newer than `latestVersion` that needs a newer Quilltap, when
   * `latestVersion` itself can be installed.
   */
  newerNeedsQuilltap?: { version: string; needsQuilltapVersion: string };
}

/**
 * A plugin the update check could not judge: npm could not be asked about it
 * (unreachable, a 404, an unreadable answer). Not the same as "nothing newer"
 * (#587).
 */
export interface PluginUpdateCheckFailure {
  /** npm package name */
  packageName: string;
  /** Currently installed version */
  currentVersion: string;
  /** Why the check could not be made */
  error: string;
}

/** What one run of the update check found: the updates, and the plugins it could not check. */
export interface UpdateCheckReport {
  updates: PluginUpdateInfo[];
  failed: PluginUpdateCheckFailure[];
}

/**
 * What the startup update check found, kept for the startup notice.
 */
export interface PluginUpdateCheck {
  /** When the check finished (ISO) */
  checkedAt: string;
  /** Updates this Quilltap can install */
  available: PluginUpdateInfo[];
  /** Updates whose newest version needs a newer Quilltap */
  needsNewerQuilltap: PluginUpdateInfo[];
}

/**
 * Enhanced plugin update info with additional metadata for UI display
 */
export interface EnhancedPluginUpdateInfo extends PluginUpdateInfo {
  /** Display title from plugin manifest */
  pluginTitle: string;
  /** Plugin description from manifest */
  pluginDescription?: string;
  /** Plugin homepage URL */
  homepage?: string;
  /** Normalized repository URL (GitHub, GitLab, etc.) */
  repository?: string;
  /** npm package URL */
  npmUrl: string;
  /** Changelog URL derived from repository */
  changelogUrl?: string;
}

/** A failed check with the plugin's display title, for the Upgrades view. */
export interface EnhancedPluginUpdateCheckFailure extends PluginUpdateCheckFailure {
  /** Display title from plugin manifest */
  pluginTitle: string;
}

/**
 * Determine if updating from current to latest is a non-breaking update.
 * Per semver:
 * - Major version change = breaking
 * - Minor/patch version change = non-breaking
 *
 * @param currentVersion - Currently installed version
 * @param latestVersion - Latest available version
 * @returns True if the update is non-breaking (minor or patch)
 */
export function isNonBreakingUpdate(currentVersion: string, latestVersion: string): boolean {
  const current = parseVersion(currentVersion);
  const latest = parseVersion(latestVersion);

  if (!current || !latest) {
    logger.warn('Failed to parse versions for comparison', {
      context: 'VersionChecker.isNonBreakingUpdate',
      currentVersion,
      latestVersion,
    });
    // When in doubt, treat as breaking to be safe
    return false;
  }

  // Major version change is breaking
  if (latest.major !== current.major) {
    return false;
  }

  // Same major version = non-breaking (minor or patch update)
  return true;
}

// ============================================================================
// NPM REGISTRY QUERIES
// ============================================================================

// Re-export getLatestVersion from the registry client so existing consumers
// that import it from this module continue to work.
export { getLatestVersion } from './registry-client';

// ============================================================================
// UPDATE CHECKING
// ============================================================================

/**
 * What a refused version needs, when it needs a newer Quilltap: built for a
 * newer plugin contract, or against a newer SDK than this Quilltap lends.
 * Undefined when the refusal is an older contract instead.
 */
function newerQuilltapRequirement(refused: RefusedVersion, published: PublishedVersion[]): string | undefined {
  const { code } = refused.assessment;
  const stamp = published.find((v) => v.version === refused.version)?.quilltap as
    | { contract?: unknown; sdkVersion?: unknown }
    | undefined;
  if (code === 'SDK_TOO_NEW') {
    return `@quilltap/plugin-sdk ${String(stamp?.sdkVersion)}; this one provides ${SDK_VERSION}`;
  }
  if (code === 'CONTRACT_MISMATCH' && typeof stamp?.contract === 'number' && stamp.contract > CONTRACT_VERSION) {
    return `plugin contract ${stamp.contract}`;
  }
  return undefined;
}

/**
 * The update for one installed plugin, judged from the packument's stamps:
 * the newest newer version this Quilltap can run, with a note of any newer
 * one that needs a newer Quilltap; or, when none can run, the newest newer
 * version with why it is not offered. Undefined when nothing is newer.
 * A plugin installed at a stable version is offered stable versions up to the
 * `latest` tag (and `latest` itself); one installed at a prerelease is also
 * offered any version above it, its release included (#576).
 */
export function judgeUpdate(
  packageName: string,
  currentVersion: string,
  published: PublishedVersion[],
  latest: string | undefined,
): PluginUpdateInfo | undefined {
  const choice = chooseInstallableVersion(packageName, published, latest, { installed: currentVersion, onlyNewer: true });
  logger.debug('Judged the published versions against the installed one', {
    context: 'VersionChecker.judgeUpdate',
    packageName,
    currentVersion,
    latest: latest ?? null,
    installedIsPrerelease: isPrerelease(currentVersion),
    chosen: choice.version ?? null,
    refused: choice.refused.map((r) => r.version),
  });

  if (choice.version) {
    const update: PluginUpdateInfo = {
      packageName,
      currentVersion,
      latestVersion: choice.version,
      isNonBreaking: isNonBreakingUpdate(currentVersion, choice.version),
    };
    for (const refused of choice.refused) {
      const needs = newerQuilltapRequirement(refused, published);
      if (needs) {
        update.newerNeedsQuilltap = { version: refused.version, needsQuilltapVersion: needs };
        break;
      }
    }
    return update;
  }

  const newest = choice.refused[0];
  if (!newest) return undefined;
  const update: PluginUpdateInfo = {
    packageName,
    currentVersion,
    latestVersion: newest.version,
    isNonBreaking: isNonBreakingUpdate(currentVersion, newest.version),
  };
  const needs = newerQuilltapRequirement(newest, published);
  if (needs) {
    update.needsQuilltapVersion = needs;
  } else {
    update.builtForOlderContract = newest.assessment.message;
  }
  return update;
}

/**
 * Check every npm-installed (site) plugin for an update. Reads only; installs
 * nothing. A plugin whose published versions could not be read is reported in
 * `failed` with the reason, never as having nothing newer (#587). Throws when
 * the installed plugins themselves cannot be read, so a caller never takes a
 * check that did not run for "everything is up to date".
 */
export async function runUpdateCheck(): Promise<UpdateCheckReport> {
  const context = 'VersionChecker.runUpdateCheck';
  const updates: PluginUpdateInfo[] = [];
  const failed: PluginUpdateCheckFailure[] = [];

  // Only check site (npm-installed) plugins, not bundled ones
  const sitePlugins = await getInstalledPlugins('site');

  if (sitePlugins.length === 0) {
    logger.debug('No npm-installed plugins to check for updates', { context });
    return { updates, failed };
  }

  // Check each plugin sequentially to avoid overwhelming npm
  for (const plugin of sitePlugins) {
    const packageName = plugin.manifest.name;
    try {
      const published = await getPublishedVersions(packageName);
      if (!published) {
        // The registry client logged the cause; the reader gets the plain fact.
        failed.push({ packageName, currentVersion: plugin.version, error: `Could not read ${packageName} from the npm registry` });
        logger.warn('Update check could not read the plugin from npm', { context, packageName });
        continue;
      }

      const updateInfo = judgeUpdate(packageName, plugin.version, published.versions, published.latest);
      if (!updateInfo) {
        logger.debug('No newer version of plugin', { context, packageName, currentVersion: plugin.version });
        continue;
      }
      updates.push(updateInfo);

      logger.info('Update available for plugin', {
        context,
        packageName,
        currentVersion: updateInfo.currentVersion,
        latestVersion: updateInfo.latestVersion,
        isNonBreaking: updateInfo.isNonBreaking,
        needsQuilltapVersion: updateInfo.needsQuilltapVersion ?? null,
        builtForOlderContract: updateInfo.builtForOlderContract ?? null,
        newerNeedsQuilltap: updateInfo.newerNeedsQuilltap ?? null,
      });
    } catch (error) {
      // Record it and carry on with the other plugins
      const message = getErrorMessage(error);
      failed.push({ packageName, currentVersion: plugin.version, error: publicErrorMessage(error) });
      logger.warn('Error checking update for plugin', { context, plugin: packageName, error: message });
    }
  }

  logger.debug('Update check finished', {
    context,
    checked: sitePlugins.length,
    updates: updates.length,
    failed: failed.map((f) => f.packageName),
  });
  return { updates, failed };
}

/**
 * The updates of {@link runUpdateCheck}, for the startup notice, which tells
 * only of updates (a plugin it could not check is logged there).
 *
 * @returns Array of plugins with available updates and their version info
 */
export async function checkForUpdates(): Promise<PluginUpdateInfo[]> {
  return (await runUpdateCheck()).updates;
}

/** Whether an update can be installed by this Quilltap. */
export function isInstallableUpdate(update: PluginUpdateInfo): boolean {
  return !update.needsQuilltapVersion && !update.builtForOlderContract;
}

/**
 * Sort a check's updates into the ones this Quilltap can install and the
 * ones that need a newer Quilltap, stamped with the time of the check. A
 * version built for an older plugin contract is in neither: nothing will run
 * it, and the Upgrades view says so.
 */
export function summarizeUpdateCheck(updates: PluginUpdateInfo[], checkedAt: Date = new Date()): PluginUpdateCheck {
  return {
    checkedAt: checkedAt.toISOString(),
    available: updates.filter(isInstallableUpdate),
    needsNewerQuilltap: updates.filter(u => !!u.needsQuilltapVersion),
  };
}

// ============================================================================
// ENHANCED UPDATE CHECKING (WITH METADATA)
// ============================================================================

/**
 * Normalize a repository URL to a clean HTTPS URL
 * Handles various formats: git+https://, git://, ssh://, and object forms
 */
function normalizeRepositoryUrl(repository: unknown): string | undefined {
  if (!repository) return undefined;

  let url: string;

  if (typeof repository === 'string') {
    url = repository;
  } else if (typeof repository === 'object' && repository !== null) {
    const repo = repository as { url?: string };
    if (repo.url) {
      url = repo.url;
    } else {
      return undefined;
    }
  } else {
    return undefined;
  }

  // Remove git+ prefix
  url = url.replace(/^git\+/, '');

  // Convert git:// to https://
  url = url.replace(/^git:\/\//, 'https://');

  // Convert SSH format to HTTPS
  url = url.replace(/^git@github\.com:/, 'https://github.com/');
  url = url.replace(/^git@gitlab\.com:/, 'https://gitlab.com/');
  url = url.replace(/^git@bitbucket\.org:/, 'https://bitbucket.org/');

  // Remove .git suffix
  url = url.replace(/\.git$/, '');

  return url;
}

/**
 * Derive a changelog URL from a repository URL
 * Returns the releases page for GitHub, etc.
 */
function deriveChangelogUrl(repositoryUrl: string | undefined): string | undefined {
  if (!repositoryUrl) return undefined;

  // GitHub: use releases page
  if (repositoryUrl.includes('github.com')) {
    return `${repositoryUrl}/releases`;
  }

  // GitLab: use -/releases
  if (repositoryUrl.includes('gitlab.com')) {
    return `${repositoryUrl}/-/releases`;
  }

  // Bitbucket: use downloads
  if (repositoryUrl.includes('bitbucket.org')) {
    return `${repositoryUrl}/downloads`;
  }

  return undefined;
}

/**
 * Check for plugin updates with enhanced metadata for UI display
 *
 * This function extends {@link runUpdateCheck} by adding plugin title, description,
 * homepage, repository URL, npm URL, and derived changelog URL for each update,
 * and the title of each plugin the check could not reach npm about. Throws
 * when the check could not run at all (the route answers a 500).
 *
 * @returns The enhanced updates, and the plugins whose check failed
 */
export async function checkForUpdatesWithMetadata(): Promise<{
  upgrades: EnhancedPluginUpdateInfo[];
  failed: EnhancedPluginUpdateCheckFailure[];
}> {
  const { updates, failed } = await runUpdateCheck();

  if (updates.length === 0 && failed.length === 0) {
    return { upgrades: [], failed: [] };
  }

  // Get installed plugins to enrich with metadata
  const sitePlugins = await getInstalledPlugins('site');
  const pluginMap = new Map(sitePlugins.map(p => [p.manifest.name, p]));

  // Enrich each update with metadata
  const upgrades: EnhancedPluginUpdateInfo[] = updates.map(update => {
    const pluginInfo = pluginMap.get(update.packageName);
    const manifest = pluginInfo?.manifest;

    // Build npm URL
    const npmUrl = `https://www.npmjs.com/package/${encodeURIComponent(update.packageName)}`;

    // Normalize repository URL
    const repository = normalizeRepositoryUrl(manifest?.repository);

    // Derive changelog URL from repository
    const changelogUrl = deriveChangelogUrl(repository);

    // Get homepage, fallback to repository if not specified
    const homepage = manifest?.homepage || repository;

    const enhanced: EnhancedPluginUpdateInfo = {
      ...update,
      pluginTitle: manifest?.title || update.packageName,
      pluginDescription: manifest?.description,
      homepage,
      repository,
      npmUrl,
      changelogUrl,
    };

    return enhanced;
  });

  const enhancedFailures: EnhancedPluginUpdateCheckFailure[] = failed.map((failure) => ({
    ...failure,
    pluginTitle: pluginMap.get(failure.packageName)?.manifest?.title || failure.packageName,
  }));

  logger.debug('Update check enriched for the Upgrades view', {
    context: 'VersionChecker.checkForUpdatesWithMetadata',
    upgrades: upgrades.length,
    failed: enhancedFailures.length,
  });
  return { upgrades, failed: enhancedFailures };
}
