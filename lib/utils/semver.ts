/**
 * Version numbers: parsing and precedence by the semver 2.0.0 rules. The one
 * place a version is compared (the plugin update check and installer, the
 * migration baseline and, through the generated core bundle, the CLI).
 *
 * @module utils/semver
 */

/**
 * Parsed semver triple. Pre-release suffixes (e.g. `-beta.1`) are not part
 * of it; only the `major.minor.patch` portion is captured.
 */
export interface ParsedVersion {
  major: number
  minor: number
  patch: number
}

/**
 * Parse a semver string into {major, minor, patch}. Returns null for input
 * that does not contain a `\d+\.\d+\.\d+` prefix (after stripping a leading
 * `v`). Anything after the third number — pre-release tags, build metadata,
 * extra dotted segments — is ignored.
 */
export function parseVersion(version: string): ParsedVersion | null {
  const cleaned = version.replace(/^v/, '')
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(cleaned)
  if (!match) return null
  return {
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
  }
}

/**
 * The prerelease identifiers of a version (`1.2.0-beta.1` → `['beta', '1']`),
 * empty for a release. Build metadata (`+…`) is not part of them.
 */
function prereleaseIdentifiers(version: string): string[] {
  const match = /^v?\d+\.\d+\.\d+-([^+]+)/.exec(version)
  return match ? match[1].split('.') : []
}

/** Whether a version carries a prerelease part (`1.2.0-beta.1`, `4.17.0-dev.105`). */
export function isPrerelease(version: string): boolean {
  return parseVersion(version) !== null && prereleaseIdentifiers(version).length > 0
}

const NUMERIC_IDENTIFIER = /^\d+$/

/** One prerelease identifier against another: numbers as numbers, below any alphanumeric one. */
function compareIdentifiers(a: string, b: string): number {
  const aNumeric = NUMERIC_IDENTIFIER.test(a)
  const bNumeric = NUMERIC_IDENTIFIER.test(b)
  if (aNumeric && bNumeric) {
    // As numbers of any size: fewer digits is smaller, then digit by digit.
    const x = a.replace(/^0+(?=\d)/, '')
    const y = b.replace(/^0+(?=\d)/, '')
    if (x.length !== y.length) return x.length < y.length ? -1 : 1
    return x === y ? 0 : x < y ? -1 : 1
  }
  if (aNumeric) return -1
  if (bNumeric) return 1
  return a === b ? 0 : a < b ? -1 : 1
}

/**
 * Compare two semver strings by semver 2.0.0 precedence. Returns -1 if a < b,
 * 0 if equal, 1 if a > b. A prerelease is lower than its release
 * (`1.2.0-beta.1` < `1.2.0`); prerelease identifiers compare numerically when
 * both are numeric, a numeric one is lower than an alphanumeric one, and when
 * one list is a prefix of the other the longer is higher. Build metadata is
 * ignored. Falls back to string comparison when either input fails to parse.
 */
export function compareVersions(a: string, b: string): number {
  const parsedA = parseVersion(a)
  const parsedB = parseVersion(b)
  if (!parsedA || !parsedB) return a.localeCompare(b)
  if (parsedA.major !== parsedB.major) return parsedA.major < parsedB.major ? -1 : 1
  if (parsedA.minor !== parsedB.minor) return parsedA.minor < parsedB.minor ? -1 : 1
  if (parsedA.patch !== parsedB.patch) return parsedA.patch < parsedB.patch ? -1 : 1

  const preA = prereleaseIdentifiers(a)
  const preB = prereleaseIdentifiers(b)
  if (preA.length === 0 || preB.length === 0) {
    if (preA.length === preB.length) return 0
    return preA.length === 0 ? 1 : -1
  }
  for (let i = 0; i < Math.min(preA.length, preB.length); i += 1) {
    const order = compareIdentifiers(preA[i], preB[i])
    if (order !== 0) return order
  }
  if (preA.length === preB.length) return 0
  return preA.length < preB.length ? -1 : 1
}

const IDENTIFIER = '(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)'
/** A whole version by the semver 2.0.0 grammar: nothing missing, nothing after it. */
const WHOLE_VERSION = new RegExp(
  `^v?(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-${IDENTIFIER}(?:\\.${IDENTIFIER})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
)

/**
 * Whether a Quilltap of version `appVersion` must leave an instance alone,
 * because a newer one has opened it (`storedVersion`, from
 * `readHighestAppVersion`). The server asks before it starts (the version
 * guard) and the CLI before it writes.
 *
 * False when either is missing or is not a version: there is nothing to
 * compare.
 */
export function isOlderThanInstance(appVersion: string | null | undefined, storedVersion: string | null | undefined): boolean {
  if (!appVersion || !storedVersion) return false
  // Spaces around a version do not count, as in the `semver` package.
  const mine = appVersion.trim()
  const stored = storedVersion.trim()
  if (!WHOLE_VERSION.test(mine) || !WHOLE_VERSION.test(stored)) return false
  return compareVersions(mine, stored) < 0
}
