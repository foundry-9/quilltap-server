/**
 * Which published version of a plugin this Quilltap can run.
 *
 * A contract-1 plugin's build stamps its `package.json` with
 * `quilltap: { contract, sdkVersion }` (`stampPackageJson`), and the npm
 * registry's full packument carries every version's `package.json` fields,
 * custom ones included. So the installer's first step and the update check
 * judge each version with `assessContract` from the packument alone, before
 * anything is downloaded (refactor-4-17-plugin-contract.md §5.6). A version
 * whose `package.json` has no stamp is never offered. That is either a build
 * for an older plugin contract or a contract-1 build whose author stamped
 * only `manifest.json`; the packument cannot tell which, so the refusal says
 * what is missing rather than guessing (#577).
 *
 * Pure: no I/O. The registry client reads the packument.
 *
 * @module plugins/published-versions
 */

import { assessContract, CONTRACT_VERSION, type ContractAssessment } from '@quilltap/plugin-sdk';
import { compareVersions, parseVersion } from '@/lib/utils/semver';

/** One version of a package as the packument lists it. */
export interface PublishedVersion {
  version: string;
  /** The version's `package.json` `quilltap` field (the contract stamp), as published. */
  quilltap?: unknown;
}

/** A published version this Quilltap cannot run, and why. */
export interface RefusedVersion {
  version: string;
  assessment: Extract<ContractAssessment, { ok: false }>;
}

/** The answer of {@link chooseInstallableVersion}. */
export interface VersionChoice {
  /** The newest version that passes, if any does. */
  version?: string;
  /** Versions newer than the choice (or every candidate, when none passes) that fail, newest first. */
  refused: RefusedVersion[];
}

/**
 * The refusal of a version whose `package.json` carries no `quilltap` stamp.
 * `assessContract`'s `CONTRACT_MISSING` message says the plugin was built for
 * an older contract, which is wrong for a contract-1 plugin whose author
 * stamped only `manifest.json` (it loads when installed by version); this
 * names what is missing instead. Same code, so callers sort it the same way.
 */
export function missingPackageStampMessage(packageName: string): string {
  return (
    `${packageName} has no Quilltap contract stamp in its package.json, so this Quilltap cannot tell which plugin contract it was built for. ` +
    `Its author must publish a build stamped by @quilltap/plugin-sdk (contract ${CONTRACT_VERSION}), which stamps package.json as well as manifest.json.`
  );
}

/** Judge one published version by the contract stamp in its `package.json`. */
export function assessPublishedVersion(packageName: string, published: PublishedVersion): ContractAssessment {
  if (!published.quilltap || typeof published.quilltap !== 'object') {
    return { ok: false, code: 'CONTRACT_MISSING', message: missingPackageStampMessage(packageName) };
  }
  const stamp = published.quilltap as { contract?: unknown; sdkVersion?: unknown };
  return assessContract({ name: packageName, contract: stamp.contract, sdkVersion: stamp.sdkVersion });
}

/** Whether a version carries a prerelease suffix (`1.2.0-beta.1`). */
function isPrerelease(version: string): boolean {
  return /^v?\d+\.\d+\.\d+-/.test(version);
}

/**
 * Pick the newest published version this Quilltap can run.
 *
 * Candidates are the versions no newer than the `latest` dist-tag, without a
 * prerelease suffix (`latest` itself always counts), and newer than `above`
 * when it is given (the installed version, for the update check). Each is
 * judged by its stamp, newest first; the first that passes is chosen, and the
 * failing ones newer than it are reported.
 *
 * @param packageName - The package, named in the refusal messages
 * @param versions - Every version the packument lists
 * @param latest - The `latest` dist-tag
 * @param above - Only versions newer than this count
 */
export function chooseInstallableVersion(
  packageName: string,
  versions: PublishedVersion[],
  latest: string | undefined,
  above?: string,
): VersionChoice {
  const candidates = versions
    .filter((v) => parseVersion(v.version) !== null)
    .filter((v) => v.version === latest || !isPrerelease(v.version))
    .filter((v) => !latest || compareVersions(v.version, latest) <= 0)
    .filter((v) => !above || compareVersions(v.version, above) > 0)
    .sort((a, b) => compareVersions(b.version, a.version));

  const refused: RefusedVersion[] = [];
  for (const candidate of candidates) {
    const assessment = assessPublishedVersion(packageName, candidate);
    if (assessment.ok) return { version: candidate.version, refused };
    refused.push({ version: candidate.version, assessment });
  }
  return { refused };
}
