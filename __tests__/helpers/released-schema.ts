/**
 * The schema snapshot the last release shipped, read from git.
 *
 * `migrations/bootstrap/current-schema.generated.json` is the schema a new
 * instance is created at. The copy of that file in the last release's tree is
 * therefore the schema every instance of that release has, and the starting
 * point of an upgrade to this one
 * (`__tests__/integration/migrations/upgrade-from-last-release.integration.test.ts`).
 *
 * The release is the one `scripts/last-release-tag.sh` names. `UPGRADE_FROM_REF`
 * names another commit or tag to start from. Nothing here reaches the network:
 * a shallow or tagless checkout has no release to read and says so.
 */

import { execFileSync } from 'child_process';
import type { SchemaSnapshot } from '@/migrations/bootstrap/schema-snapshot';

const SNAPSHOT_PATH = 'migrations/bootstrap/current-schema.generated.json';

export type ReleasedSchema =
  | {
      found: true;
      /** The commit or tag the snapshot was read from. */
      ref: string;
      snapshot: SchemaSnapshot;
    }
  | {
      found: false;
      /** Why there is no released snapshot to start from. */
      reason: string;
      /** `UPGRADE_FROM_REF` asked for this ref by name, so its absence is an error. */
      requested: boolean;
    };

let cached: ReleasedSchema | undefined;

function git(args: string[]): string {
  return execFileSync('git', args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function lastReleaseRef(): string | { reason: string } {
  try {
    if (git(['rev-parse', '--is-shallow-repository']) === 'true') {
      return { reason: 'this is a shallow clone' };
    }
    // The script fetches tags when it finds none; a test must not.
    if (git(['tag', '--list', 'rel/*', '[0-9]*.[0-9]*.[0-9]*']) === '') {
      return { reason: 'this checkout has no release tags' };
    }
    const ref = execFileSync('bash', ['scripts/last-release-tag.sh'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return ref || { reason: 'scripts/last-release-tag.sh named no release' };
  } catch {
    return { reason: 'git could not name the last release' };
  }
}

/** The last release's schema snapshot, or why there is none. Read once per test file. */
export function findReleasedSchema(): ReleasedSchema {
  if (cached) return cached;

  const requestedRef = process.env.UPGRADE_FROM_REF?.trim();
  const requested = Boolean(requestedRef);
  const ref = requestedRef || lastReleaseRef();
  if (typeof ref !== 'string') {
    cached = { found: false, reason: ref.reason, requested };
    return cached;
  }

  let text: string;
  try {
    text = git(['show', `${ref}:${SNAPSHOT_PATH}`]);
  } catch {
    cached = {
      found: false,
      reason: `${ref} has no ${SNAPSHOT_PATH} (a release from before new instances were created at the current schema, #712)`,
      requested,
    };
    return cached;
  }

  try {
    const snapshot = JSON.parse(text) as SchemaSnapshot;
    if (!snapshot.migrationIds?.length || !snapshot.databases?.main?.objects?.length) {
      throw new Error('empty snapshot');
    }
    cached = { found: true, ref, snapshot };
  } catch (error) {
    cached = {
      found: false,
      reason: `the snapshot at ${ref} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      requested,
    };
  }
  return cached;
}
