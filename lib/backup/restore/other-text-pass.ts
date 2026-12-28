/**
 * Whether a backup was made before the release whose start-up closed the text
 * files, other than Markdown, that their own frontmatter closes
 * (`close-other-text-by-frontmatter-v1`, 5.0.6). A restore of such a backup runs
 * the same pass over the rows it wrote (`closeHeldTextByFrontmatter`). A backup
 * made since holds such a file open only where it is open by the rule of today,
 * which reads no frontmatter in a text file that was never closed, so it is left
 * alone.
 *
 * Taken for an older one, since the pass only ever closes: a backup that does
 * not say what made it, or says it in no way that can be read; a build before
 * the release (`5.0.6-bugfix.3`); and a development build of 5.1.0, of which
 * the first ones were cut before the pass was written and carry the same number.
 *
 * @module backup/restore/other-text-pass
 */

import { compareVersions, parseVersion } from '@/lib/utils/semver';

/** The release that first ships the one-time pass. */
export const OTHER_TEXT_CLOSED_SINCE = '5.0.6';

/** The development line that was open before the pass was written: its builds are `5.1.0-dev.N`, with it or without. */
const DEV_LINE_WITHOUT_THE_PASS = { major: 5, minor: 1, patch: 0 };

export function backupPredatesOtherTextPass(appVersion: string | null | undefined): boolean {
  const parsed = appVersion ? parseVersion(appVersion) : null;
  if (!appVersion || !parsed) return true;
  if (compareVersions(appVersion, OTHER_TEXT_CLOSED_SINCE) < 0) return true;
  const { major, minor, patch } = DEV_LINE_WITHOUT_THE_PASS;
  const isThatLine = parsed.major === major && parsed.minor === minor && parsed.patch === patch;
  // A prerelease of that line, never its release: `5.1.0-dev.4` is lower than `5.1.0`.
  return isThatLine && compareVersions(appVersion, `${major}.${minor}.${patch}`) < 0;
}
