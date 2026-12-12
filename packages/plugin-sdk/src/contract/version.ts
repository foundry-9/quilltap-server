/**
 * The plugin contract's version, the build stamps and the one check of them.
 *
 * `CONTRACT_VERSION` is a whole number that changes only when something a
 * plugin can import changes incompatibly; it always equals the major version
 * of `@quilltap/plugin-sdk` (a test holds the two equal). A plugin's build
 * writes the contract and the SDK version it compiled against into its
 * `manifest.json` (`stampManifest`) and its `package.json` (`stampPackageJson`),
 * and the host loads a plugin only when `assessContract` passes.
 *
 * @module @quilltap/plugin-sdk/contract/version
 */

import { SDK_VERSION } from './version.generated';

export { SDK_VERSION };

/** The plugin contract this SDK defines. Equal to the SDK's major version. */
export const CONTRACT_VERSION = 1;

/** The package a plugin is told to rebuild against. */
const SDK_PACKAGE = '@quilltap/plugin-sdk';

/** What the build writes into a plugin's manifest. */
export interface ContractStamp {
  contract: number;
  sdkVersion: string;
}

/**
 * Stamp a manifest with the contract and SDK version this build compiles
 * against. Returns a copy; the input is not changed.
 */
export function stampManifest<M extends object>(manifest: M): M & ContractStamp {
  return { ...manifest, contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION };
}

/**
 * Stamp a plugin's `package.json` with the same facts, under a `quilltap`
 * key, so a registry listing can be judged without downloading the package.
 * Returns a copy; other `quilltap` keys are kept.
 */
export function stampPackageJson<P extends object>(
  pkg: P
): P & { quilltap: ContractStamp & Record<string, unknown> } {
  const existing = (pkg as { quilltap?: unknown }).quilltap;
  const quilltap = existing && typeof existing === 'object' ? (existing as Record<string, unknown>) : {};
  return { ...pkg, quilltap: { ...quilltap, contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION } };
}

/** Why a plugin's contract stamp is refused. */
export type ContractRefusalCode = 'CONTRACT_MISSING' | 'CONTRACT_MISMATCH' | 'SDK_TOO_NEW';

/** The answer of {@link assessContract}. */
export type ContractAssessment =
  | { ok: true }
  | { ok: false; code: ContractRefusalCode; message: string };

/** What {@link assessContract} reads: a manifest, or a `package.json`'s `quilltap` stamp with a name. */
export interface ContractStampSource {
  name?: string;
  contract?: unknown;
  sdkVersion?: unknown;
}

/** `[major, minor, patch]` of a version, ignoring any prerelease or build; null when it is not one. */
function versionTriple(version: unknown): [number, number, number] | null {
  if (typeof version !== 'string') return null;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isAbove(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

/**
 * Whether a plugin built with this stamp can be loaded by a host that
 * provides `hostSdkVersion` of the SDK.
 *
 * - `CONTRACT_MISSING`: no `contract` — built for an older plugin contract.
 * - `CONTRACT_MISMATCH`: a different contract number.
 * - `SDK_TOO_NEW`: built against a newer SDK of the same contract than the
 *   host provides, so it may call runtime the host's copy does not have.
 *
 * @param stamp - The manifest (or a package's `quilltap` stamp with its name)
 * @param hostSdkVersion - The SDK version the host lends (default: this SDK's)
 */
export function assessContract(stamp: ContractStampSource, hostSdkVersion: string = SDK_VERSION): ContractAssessment {
  const name = typeof stamp.name === 'string' && stamp.name ? stamp.name : 'This plugin';

  if (stamp.contract === undefined || stamp.contract === null) {
    return {
      ok: false,
      code: 'CONTRACT_MISSING',
      message: `${name} was built for an older Quilltap plugin contract. Rebuild it against ${SDK_PACKAGE} (contract ${CONTRACT_VERSION}).`,
    };
  }

  if (stamp.contract !== CONTRACT_VERSION) {
    const theirs = String(stamp.contract);
    const newer = typeof stamp.contract === 'number' && stamp.contract > CONTRACT_VERSION;
    return {
      ok: false,
      code: 'CONTRACT_MISMATCH',
      message: newer
        ? `${name} was built for plugin contract ${theirs}; this Quilltap loads contract ${CONTRACT_VERSION}. Update Quilltap.`
        : `${name} was built for plugin contract ${theirs}; this Quilltap loads contract ${CONTRACT_VERSION}. Rebuild it against ${SDK_PACKAGE} ${CONTRACT_VERSION}.x.`,
    };
  }

  const built = versionTriple(stamp.sdkVersion);
  const host = versionTriple(hostSdkVersion);
  if (built && host && isAbove(built, host)) {
    return {
      ok: false,
      code: 'SDK_TOO_NEW',
      message: `${name} needs ${SDK_PACKAGE} ${String(stamp.sdkVersion)}; this Quilltap provides ${hostSdkVersion}. Update Quilltap.`,
    };
  }

  return { ok: true };
}
