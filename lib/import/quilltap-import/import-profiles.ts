/**
 * Import connection / image / embedding profiles: the one profile import loop
 * (`importProfilesOfKind`, `lib/profiles/transfer.ts`), run through this
 * import's `insertUnderPolicy` and counted with its tally. None ever restores
 * an API key: a created profile has `apiKeyId: null`, and an overwritten one
 * keeps the key it already had. Names are claimed under the name rule
 * (`lib/profiles/names.ts`), so an incoming name already used here gets
 * " (2)", " (3)" … rather than failing on the unique index.
 *
 * @module import/quilltap-import/import-profiles
 */

import { logger } from '@/lib/logger';
import { type RepositoryContainer } from '@/lib/repositories/factory';
import type { ConnectionProfile, ImageProfile, EmbeddingProfile } from '@/lib/schemas/types';
import type { DefaultableProfile } from '@/lib/database/repositories/defaultable-profile.repository';
import type { ProfileKind } from '@/lib/profiles/kinds';
import { profileKindBase } from '@/lib/profiles/kind-descriptors';
import { importProfilesOfKind } from '@/lib/profiles/transfer';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { type ImportOptions, type IdMappingState, type ImportCounts, countsFrom, noteWritten } from './types';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

/** Import one kind's bundle rows under this import's conflict strategy. */
export async function importProfiles(
  kind: ProfileKind,
  profiles: DefaultableProfile[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts> {
  const base = profileKindBase(kind);
  const tally = new OutcomeTally();
  await importProfilesOfKind(base, profiles, {
    repos,
    warnings,
    insert: async (row) => {
      noteWritten(idMaps, tally.add(await insertUnderPolicy({
        ...row,
        strategy: options.conflictStrategy,
        preserveIds: options.preserveIds,
        idMap: idMaps[base.bundleKey],
        warnings,
      })));
    },
    noteFailed: () => {
      tally.add({ status: 'failed' });
    },
  });
  moduleLogger.debug('Imported profiles', { kind, created: tally.created, updated: tally.updated, skipped: tally.skipped, failed: tally.failed });
  return countsFrom(tally);
}

export const importConnectionProfiles = (
  profiles: ConnectionProfile[], options: ImportOptions, idMaps: IdMappingState, repos: RepositoryContainer, warnings: string[]
): Promise<ImportCounts> => importProfiles('connection', profiles, options, idMaps, repos, warnings);

export const importImageProfiles = (
  profiles: ImageProfile[], options: ImportOptions, idMaps: IdMappingState, repos: RepositoryContainer, warnings: string[]
): Promise<ImportCounts> => importProfiles('image', profiles, options, idMaps, repos, warnings);

export const importEmbeddingProfiles = (
  profiles: EmbeddingProfile[], options: ImportOptions, idMaps: IdMappingState, repos: RepositoryContainer, warnings: string[]
): Promise<ImportCounts> => importProfiles('embedding', profiles, options, idMaps, repos, warnings);
