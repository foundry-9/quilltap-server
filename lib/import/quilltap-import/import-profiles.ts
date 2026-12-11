/**
 * Import connection / image / embedding profiles. All three go through
 * `insertUnderPolicy`, and none ever restores an API key: a created profile
 * has `apiKeyId: null`, and an overwritten one keeps the key it already had.
 *
 * Names are unique within each kind, ignoring case and surrounding spaces
 * (`lib/profiles/names.ts`, backed by a unique index per table), so every
 * write claims a free name: an incoming name already used here gets " (2)",
 * " (3)" … rather than failing on the index.
 *
 * @module import/quilltap-import/import-profiles
 */

import { logger } from '@/lib/logger';
import { type RepositoryContainer } from '@/lib/repositories/factory';
import type {
  ConnectionProfile,
  ImageProfile,
  EmbeddingProfile,
} from '@/lib/schemas/types';
import { normalizeProfileName, makeUniqueProfileName } from '@/lib/profiles/names';
import { seedLegacyConnectionProfileFields } from '@/lib/llm/connection-profile-legacy-fields';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { type ImportOptions, type IdMappingState, type ImportCounts, countsFrom, noteWritten } from './types';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

/**
 * The profile columns a bundle carries: no id, owner, timestamps, key or
 * `isDefault`. An imported profile never arrives as the default (#512): a
 * created row is written with `isDefault: false`, and an overwrite leaves the
 * existing row's flag as it was, so an import can neither add a second
 * default nor take away the only one.
 */
function profileFields<P extends { id: string; userId?: string; createdAt?: string; updatedAt?: string; apiKeyId?: string | null; isDefault?: boolean }>(
  profile: P
): Omit<P, 'id' | 'userId' | 'createdAt' | 'updatedAt' | 'apiKeyId' | 'isDefault'> {
  const { id: _id, userId: _userId, createdAt: _c, updatedAt: _u, apiKeyId: _key, isDefault: _default, ...fields } = profile;
  if (_default) {
    moduleLogger.debug('Imported profile arrives as not default', { profileId: _id, name: (profile as { name?: string }).name });
  }
  return fields;
}

/**
 * The names already taken in one kind, and a claim that hands back a free one
 * (the wanted name, or it with " (2)", " (3)" …) and marks it taken. `release`
 * frees an overwritten row's old name, which the overwrite replaces.
 */
function createNameClaims(kind: string, existingNames: string[]) {
  const taken = new Set(existingNames.map(normalizeProfileName));
  return {
    claim(wanted: string): string {
      const unique = makeUniqueProfileName(wanted, taken);
      if (unique !== wanted) {
        moduleLogger.debug('Renamed profile on import to avoid a name collision', { kind, from: wanted, to: unique });
      }
      taken.add(normalizeProfileName(unique));
      return unique;
    },
    release(name: string): void {
      taken.delete(normalizeProfileName(name));
    },
  };
}

export async function importConnectionProfiles(
  profiles: ConnectionProfile[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts> {
  const tally = new OutcomeTally();

  // Seed the taken-name set from existing profiles and add each
  // freshly-inserted name as we go.
  const names = createNameClaims('connection profile', (await repos.connections.findAll()).map((p) => p.name));

  for (const rawProfile of profiles) {
    let profile: ConnectionProfile;
    try {
      // Older exports predate some of the columns; seed them so the bundle's
      // age, not the table DEFAULT, decides what the profile comes back as.
      // Shared with backup restore so the two paths can't drift. Inside the
      // per-item guard: one item that fails to seed is named and skipped, not
      // the whole import (bug 105).
      profile = seedLegacyConnectionProfileFields(rawProfile);
    } catch (error) {
      tally.add({ status: 'failed' });
      warnings.push(`Failed to import connection profile "${rawProfile.name}": ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (rawProfile.multiCharacterPrefill === undefined || rawProfile.supportsImageUpload === undefined) {
      moduleLogger.debug('Seeded connection-profile columns the bundle predates', {
        profileId: profile.id,
        provider: profile.provider,
        seededMultiCharacterPrefill: rawProfile.multiCharacterPrefill === undefined,
        seededSupportsImageUpload: rawProfile.supportsImageUpload === undefined,
      });
    }
    const fields = profileFields(profile);

    noteWritten(idMaps, tally.add(await insertUnderPolicy<ConnectionProfile>({
      kind: 'connection profile',
      label: profile.name,
      incomingId: profile.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => repos.connections.findById(profile.id),
      create: ({ id, duplicate }) => repos.connections.create(
        {
          ...fields,
          apiKeyId: null, // Don't restore API keys
          isDefault: false, // Never arrives as the default (#512)
          name: names.claim(duplicate ? `${fields.name} (imported)` : fields.name),
        },
        id ? { id } : undefined
      ),
      update: async (existing) => {
        // The overwritten row's name is no longer taken by it.
        names.release(existing.name);
        // apiKeyId is left out of the patch: the existing key stays.
        await repos.connections.update(existing.id, { ...fields, name: names.claim(fields.name) });
      },
      idMap: idMaps.connectionProfiles,
      warnings,
    })));
  }

  return countsFrom(tally);
}

export async function importImageProfiles(
  profiles: ImageProfile[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts> {
  const tally = new OutcomeTally();
  const names = createNameClaims('image profile', (await repos.imageProfiles.findAll()).map((p) => p.name));
  for (const profile of profiles) {
    const fields = profileFields(profile);
    noteWritten(idMaps, tally.add(await insertUnderPolicy<ImageProfile>({
      kind: 'image profile',
      label: profile.name,
      incomingId: profile.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => repos.imageProfiles.findById(profile.id),
      create: ({ id, duplicate }) => repos.imageProfiles.create(
        {
          ...fields,
          apiKeyId: null, // Don't restore API keys
          isDefault: false, // Never arrives as the default (#512)
          name: names.claim(duplicate ? `${fields.name} (imported)` : fields.name),
        },
        id ? { id } : undefined
      ),
      update: async (existing) => {
        // The overwritten row's name is no longer taken by it.
        names.release(existing.name);
        await repos.imageProfiles.update(existing.id, { ...fields, name: names.claim(fields.name) });
      },
      idMap: idMaps.imageProfiles,
      warnings,
    })));
  }
  return countsFrom(tally);
}

export async function importEmbeddingProfiles(
  profiles: EmbeddingProfile[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[]
): Promise<ImportCounts> {
  const tally = new OutcomeTally();
  const names = createNameClaims('embedding profile', (await repos.embeddingProfiles.findAll()).map((p) => p.name));
  for (const profile of profiles) {
    const fields = profileFields(profile);
    noteWritten(idMaps, tally.add(await insertUnderPolicy<EmbeddingProfile>({
      kind: 'embedding profile',
      label: profile.name,
      incomingId: profile.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      findExisting: () => repos.embeddingProfiles.findById(profile.id),
      create: ({ id, duplicate }) => repos.embeddingProfiles.create(
        {
          ...fields,
          apiKeyId: null, // Don't restore API keys
          isDefault: false, // Never arrives as the default (#512)
          name: names.claim(duplicate ? `${fields.name} (imported)` : fields.name),
        },
        id ? { id } : undefined
      ),
      update: async (existing) => {
        // The overwritten row's name is no longer taken by it.
        names.release(existing.name);
        await repos.embeddingProfiles.update(existing.id, { ...fields, name: names.claim(fields.name) });
      },
      idMap: idMaps.embeddingProfiles,
      warnings,
    })));
  }
  return countsFrom(tally);
}
