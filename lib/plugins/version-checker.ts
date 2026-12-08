/**
 * Plugin Version Checker
 *
 * Checks npm registry for available updates to installed plugins.
 * Uses semver to determine if updates are breaking (major) or non-breaking (minor/patch),
 * and reads each offered version's manifest to tell whether this Quilltap can
 * run it. The check only reads: it never installs anything. Startup runs it
 * once to say that updates exist; the user installs from Settings > Plugins.
 */

import { logger } from '@/lib/logger';
import { parseVersion, compareVersions } from '@/lib/utils/semver';
import { assessContract, CONTRACT_VERSION, safeValidateManifest, SDK_VERSION } from '@quilltap/plugin-sdk';
import { getInstalledPlugins } from './installer';
import {
  isLegacyManifestData,
  isPluginCompatible,
  safeValidatePluginManifest as safeValidateLegacyManifest,
} from './legacy-contract';
import {
  getLatestVersion as getLatestVersionFromRegistry,
  readPublishedManifest,
} from './registry-client';
import packageJson from '@/package.json';

// ============================================================================
// TYPES
// ============================================================================

export interface PluginUpdateInfo {
  /** npm package name */
  packageName: string;
  /** Currently installed version */
  currentVersion: string;
  /** Latest version available on npm */
  latestVersion: string;
  /** True if update is minor/patch (non-breaking per semver) */
  isNonBreaking: boolean;
  /**
   * Set when the offered version fails this Quilltap's compatibility check:
   * the Quilltap version range its manifest asks for. Such a version is shown,
   * not installed.
   */
  needsQuilltapVersion?: string;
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
 * Read an offered version's manifest and say which Quilltap it needs, when
 * this one cannot run it: a contract-0 manifest's `compatibility` range, or a
 * contract-1 stamp for a newer contract or SDK. Undefined when it can, or when
 * the manifest cannot be read (the install's own checks will judge it then).
 */
async function findQuilltapRequirement(packageName: string, version: string): Promise<string | undefined> {
  const raw = await readPublishedManifest(packageName, version);
  if (raw === null) {
    logger.debug('Could not read the offered manifest; leaving compatibility to the install', {
      context: 'VersionChecker.findQuilltapRequirement',
      packageName,
      version,
    });
    return undefined;
  }

  if (!isLegacyManifestData(raw)) {
    // Contract 1: the stamp decides. A version built for a newer contract or
    // SDK than this Quilltap lends needs a newer Quilltap; any other refusal
    // is left to the install, which reports it.
    const stamped = safeValidateManifest(raw);
    if (!stamped.success) return undefined;
    const assessment = assessContract(stamped.data);
    const needsNewer =
      !assessment.ok &&
      (assessment.code === 'SDK_TOO_NEW' ||
        (assessment.code === 'CONTRACT_MISMATCH' && typeof stamped.data.contract === 'number' && stamped.data.contract > CONTRACT_VERSION));
    if (!needsNewer) return undefined;
    const requirement =
      assessment.code === 'SDK_TOO_NEW'
        ? `@quilltap/plugin-sdk ${String(stamped.data.sdkVersion)}; this one provides ${SDK_VERSION}`
        : `plugin contract ${String(stamped.data.contract)}`;
    logger.debug('Offered version needs a newer plugin contract', {
      context: 'VersionChecker.findQuilltapRequirement',
      packageName,
      version,
      requirement,
    });
    return requirement;
  }

  const validation = safeValidateLegacyManifest(raw);
  if (!validation.success) {
    logger.debug('Offered manifest does not validate; leaving it to the install', {
      context: 'VersionChecker.findQuilltapRequirement',
      packageName,
      version,
    });
    return undefined;
  }

  const manifest = validation.data;
  if (isPluginCompatible(manifest, packageJson.version)) {
    return undefined;
  }

  const { quilltapVersion, quilltapMaxVersion } = manifest.compatibility;
  const requirement = quilltapMaxVersion ? `${quilltapVersion}, ${quilltapMaxVersion}` : quilltapVersion;
  logger.debug('Offered version needs a different Quilltap', {
    context: 'VersionChecker.findQuilltapRequirement',
    packageName,
    version,
    requirement,
    current: packageJson.version,
  });
  return requirement;
}

/**
 * Check all npm-installed (site) plugins for available updates. Reads only;
 * installs nothing.
 *
 * @returns Array of plugins with available updates and their version info
 */
export async function checkForUpdates(): Promise<PluginUpdateInfo[]> {
  const updates: PluginUpdateInfo[] = [];

  try {
    // Only check site (npm-installed) plugins, not bundled ones
    const sitePlugins = await getInstalledPlugins('site');

    if (sitePlugins.length === 0) {
      logger.debug('No npm-installed plugins to check for updates', {
        context: 'VersionChecker.checkForUpdates',
      });
      return [];
    }

    // Check each plugin sequentially to avoid overwhelming npm
    for (const plugin of sitePlugins) {
      try {
        const packageName = plugin.manifest.name;
        const currentVersion = plugin.version;
        const latestVersion = await getLatestVersionFromRegistry(packageName);

        if (!latestVersion) {
          continue;
        }

        // Check if an update is available
        if (compareVersions(latestVersion, currentVersion) > 0) {
          const updateInfo: PluginUpdateInfo = {
            packageName,
            currentVersion,
            latestVersion,
            isNonBreaking: isNonBreakingUpdate(currentVersion, latestVersion),
          };

          const requirement = await findQuilltapRequirement(packageName, latestVersion);
          if (requirement) {
            updateInfo.needsQuilltapVersion = requirement;
          }

          updates.push(updateInfo);

          logger.info('Update available for plugin', {
            context: 'VersionChecker.checkForUpdates',
            packageName,
            currentVersion,
            latestVersion,
            isNonBreaking: updateInfo.isNonBreaking,
            needsQuilltapVersion: updateInfo.needsQuilltapVersion ?? null,
          });
        }
      } catch (error) {
        // Log but continue checking other plugins
        logger.warn('Error checking update for plugin', {
          context: 'VersionChecker.checkForUpdates',
          plugin: plugin.manifest.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return updates;
  } catch (error) {
    logger.error(
      'Failed to check for plugin updates',
      { context: 'VersionChecker.checkForUpdates' },
      error instanceof Error ? error : new Error(String(error))
    );
    return [];
  }
}

/**
 * Sort a check's updates into the ones this Quilltap can install and the
 * ones that need a newer Quilltap, stamped with the time of the check.
 */
export function summarizeUpdateCheck(updates: PluginUpdateInfo[], checkedAt: Date = new Date()): PluginUpdateCheck {
  return {
    checkedAt: checkedAt.toISOString(),
    available: updates.filter(u => !u.needsQuilltapVersion),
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
 * This function extends checkForUpdates() by adding plugin title, description,
 * homepage, repository URL, npm URL, and derived changelog URL for each update.
 *
 * @returns Array of enhanced plugin update info with metadata
 */
export async function checkForUpdatesWithMetadata(): Promise<EnhancedPluginUpdateInfo[]> {
  try {
    // Get basic update info
    const updates = await checkForUpdates();

    if (updates.length === 0) {
      return [];
    }

    // Get installed plugins to enrich with metadata
    const sitePlugins = await getInstalledPlugins('site');
    const pluginMap = new Map(sitePlugins.map(p => [p.manifest.name, p]));

    // Enrich each update with metadata
    const enhancedUpdates: EnhancedPluginUpdateInfo[] = updates.map(update => {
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

    return enhancedUpdates;
  } catch (error) {
    logger.error(
      'Failed to check for plugin updates with metadata',
      { context: 'VersionChecker.checkForUpdatesWithMetadata' },
      error instanceof Error ? error : new Error(String(error))
    );
    return [];
  }
}
