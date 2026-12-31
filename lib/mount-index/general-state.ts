/**
 * General (instance-wide) state — read/write helpers for the `state.json`
 * document at the root of the singleton "Quilltap General" mount point.
 *
 * General state is the bottom tier of the four-tier state cascade
 * (chat → project → group → general). It is the instance-wide default layer:
 * keys set here are visible to every chat unless a narrower tier overrides
 * them. There is no entity row for it — it is simply a JSON document living at
 * the mount root, provisioned idempotently at startup the same way character
 * vaults get their `metadata.json` (`ensureCharacterMetadataFile`) and the
 * general mount gets its `Scenarios/` folder (the scenario location's `ensure`).
 *
 * All helpers degrade gracefully when the mount has not yet been provisioned
 * (the race window before start-up finishes migrations): reads return
 * `{}`, `ensure` no-ops, and only the authenticated `write` path throws.
 *
 * @module mount-index/general-state
 */

import { logger } from '@/lib/logger';
import { getGeneralMountPointId } from '@/lib/instance-settings';
// The store modules below reach the repositories through the locator, which
// needs the factory loaded wherever this module is.
import '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import {
  readDatabaseDocumentIfExists,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { assertFixedPathsFree, isPathLinked } from '@/lib/mount-index/vault-projection';
import { getErrorMessage } from '@/lib/error-utils';
import { readStateJsonBody, findUnreadableStateJson, type UnreadableStateJson } from '@/lib/utils/state-json';

/** Relative path of the general state document inside the mount. */
export const GENERAL_STATE_JSON_PATH = 'state.json';

/**
 * Idempotent: ensure a `state.json` exists at the root of the "Quilltap
 * General" mount, seeding an empty `{}` if not.
 *
 * Returns true when it created the file, false when the file already existed
 * or the mount is not yet provisioned, or takes no write (the next start asks
 * again; until then the file reads as empty). Existence is checked directly rather
 * than by parsing: a body the user has hand-edited into invalid JSON is still
 * their state and must never be "healed" into an empty one — mirroring
 * `ensureCharacterMetadataFile`. Any file at the path counts, an upload that is
 * not a document included: seeding would replace it (#1033).
 */
export async function ensureGeneralStateFile(): Promise<boolean> {
  const mountPointId = await getGeneralMountPointId();
  if (!mountPointId) {
    return false;
  }

  if (await isPathLinked(mountPointId, GENERAL_STATE_JSON_PATH)) {
    logger.debug('[GeneralState] state.json already present; not seeded', { mountPointId });
    return false;
  }

  if (!(await storeTakesWrites(mountPointId, 'general-state.ensureGeneralStateFile'))) {
    logger.debug('[GeneralState] state.json not seeded: the store takes no write', { mountPointId });
    return false;
  }

  await writeDatabaseDocument(mountPointId, GENERAL_STATE_JSON_PATH, '{}');
  return true;
}

/** General state as read, and whether the file could be used at all. */
export interface GeneralStateTier {
  state: Record<string, unknown>;
  /** False when `state` is `{}` only because the file could not be read or used (#1046). */
  readable: boolean;
}

/**
 * Read general state. Returns `{}` when the mount is not yet provisioned, the
 * document is missing, or its body is unparseable — the last case warns but
 * never throws, matching the group store overlay's corrupt-`state.json`
 * behaviour (state is not the keystone document).
 */
export async function readGeneralState(): Promise<Record<string, unknown>> {
  return (await readGeneralStateTier()).state;
}

/**
 * {@link readGeneralState} for a caller that must tell an empty tier from one
 * it could not read: a failed read (of the store's id too), an unparseable body
 * and a body that is not an object are `readable: false`; a missing file or
 * mount is just empty.
 */
export async function readGeneralStateTier(): Promise<GeneralStateTier> {
  let mountPointId: string | null;
  try {
    mountPointId = await getGeneralMountPointId();
  } catch (error) {
    logger.warn("[GeneralState] The General store's id could not be read; defaulting to {}", {
      error: getErrorMessage(error),
    });
    return { state: {}, readable: false };
  }
  if (!mountPointId) {
    return { state: {}, readable: true };
  }

  try {
    const content = await readDatabaseDocumentIfExists(mountPointId, GENERAL_STATE_JSON_PATH);
    if (content === null) {
      return { state: {}, readable: true };
    }
    // The one verdict on a state.json body, shared with the group/project
    // store overlay and the Almanack's content-problems check.
    const reading = readStateJsonBody(content);
    if (reading.kind === 'unparseable') {
      logger.warn('[GeneralState] state.json unparseable; defaulting to {}', {
        mountPointId,
        error: reading.error,
      });
      return { state: {}, readable: false };
    }
    if (reading.kind === 'not-object') {
      logger.warn('[GeneralState] state.json is not a JSON object; defaulting to {}', {
        mountPointId,
      });
      return { state: {}, readable: false };
    }
    return { state: reading.state, readable: true };
  } catch (error) {
    logger.warn('[GeneralState] state.json could not be read; defaulting to {}', {
      mountPointId,
      error: getErrorMessage(error),
    });
    return { state: {}, readable: false };
  }
}

/**
 * General `state.json` when it exists but {@link readGeneralState} reads it as
 * `{}` (unparseable, or not an object), with its raw text; `null` when it is
 * absent, fine, or the mount is not provisioned (#700). Throws when the file or
 * the store's id cannot be read at all, so the caller never mistakes that for
 * "fine".
 */
export async function readGeneralStateUnreadable(): Promise<UnreadableStateJson | null> {
  const mountPointId = await getGeneralMountPointId();
  if (!mountPointId) return null;
  const content = await readDatabaseDocumentIfExists(mountPointId, GENERAL_STATE_JSON_PATH);
  const unreadable = findUnreadableStateJson(content);
  logger.debug('[GeneralState] state.json readability checked', {
    mountPointId,
    present: content !== null,
    unreadable: unreadable !== null,
  });
  return unreadable;
}

/**
 * General state for the State dialog, from one read of the file: the state, and
 * the raw text when the file is there but reads as `{}` (#700). A missing file
 * or mount is an empty state.
 *
 * @throws when the store's id or the file cannot be read. A dialog opened empty
 * would save over what is stored.
 */
export async function readGeneralStateForEditor(): Promise<{
  state: Record<string, unknown>;
  unreadable: UnreadableStateJson | null;
}> {
  return withStrictRepositoryFailures(async () => {
    const mountPointId = await getGeneralMountPointId();
    const content = mountPointId
      ? await readDatabaseDocumentIfExists(mountPointId, GENERAL_STATE_JSON_PATH)
      : null;
    const reading = content === null ? null : readStateJsonBody(content);
    const unreadable = findUnreadableStateJson(content);
    logger.debug('[GeneralState] General state read for its editor', {
      mountPointId,
      present: content !== null,
      unreadable: unreadable !== null,
    });
    return { state: reading?.kind === 'ok' ? reading.state : {}, unreadable };
  });
}

/**
 * Overwrite general state wholesale. Throws when the store's id cannot be read,
 * when the mount has not yet been provisioned, since this only fires from
 * authenticated write paths where the mount should already exist (matching `setGeneralScenarioDefault`), and with
 * `FixedPathOccupiedError` when an upload that is not a document holds the
 * path (#1033).
 */
export async function writeGeneralState(state: Record<string, unknown>): Promise<void> {
  const mountPointId = await getGeneralMountPointId();
  if (!mountPointId) {
    throw new Error('Quilltap General mount has not been provisioned yet');
  }
  await assertFixedPathsFree(mountPointId, [GENERAL_STATE_JSON_PATH]);
  await writeDatabaseDocument(
    mountPointId,
    GENERAL_STATE_JSON_PATH,
    JSON.stringify(state ?? {}, null, 2),
  );
}
