/**
 * Import, restore and key association for every profile kind (refactor 4.17
 * profile kernel, §5.12): one loop each, run once per kind over
 * `PROFILE_KINDS` with the kind's base (`lib/profiles/kind-descriptors.ts`).
 * Nothing here asks which kind it serves.
 *
 * - **Import** (`importProfilesOfKind`): a `.qtap` bundle's rows, through the
 *   caller's insert policy. A row carries its bundle fields without id,
 *   owner, timestamps, key or `isDefault`, seeded as the kind says; a created
 *   row has no key and is not the default (#512), an overwrite patches in
 *   place and leaves the row's key and default flag as they were. Every write
 *   claims a free name (" (2)", " (3)" …), after the "(imported)" suffix on
 *   the duplicate strategy, and an overwrite releases the row's old name.
 * - **Restore** (`restoreProfilesOfKind`): a backup's rows, each under its
 *   archived id and timestamps, seeded, with a free name and no key. In
 *   `new-account` mode nothing arrives as the default; in `replace` mode the
 *   destination was emptied first, so the archive's own flags stand.
 * - **Key association** (`associateKeysOfKind`): a profile whose row needs a
 *   key (`storedProfileNeedsKey`: never a Courier connection profile) and has
 *   none that is stored is given the key the caller picks for its provider.
 *
 * Domain layer and server only. The insert policy and its tally are the
 * callers' (`lib/import/`, `lib/backup/`, orchestration layer), so they come
 * in as arguments: the import and restore contexts below.
 *
 * @module profiles/transfer
 */

import { logger } from '@/lib/logger'
import { getErrorMessage, toError } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'
import { withoutLegacyOwner } from '@/lib/database/legacy-owner-columns'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { DefaultableProfile } from '@/lib/database/repositories/defaultable-profile.repository'
import type { ApiKey } from '@/lib/schemas/types'
import { normalizeProfileName, makeUniqueProfileName } from '@/lib/profiles/names'
import { storedProfileNeedsKey } from './resolve-api-key'
import type { ProfileKind } from './kinds'
import type { ProfileKindBase } from './kind-descriptors'
import { stillThere } from '@/lib/database/repository-errors'

const moduleLogger = logger.child({ module: 'profiles:transfer' })

/** A profile row as a bundle or backup carries it. */
type TransferredProfile = DefaultableProfile & { apiKeyId?: string | null; userId?: string }

/** The row a repository creates: everything but the columns it stamps. */
type NewRow<P extends DefaultableProfile> = Omit<P, 'id' | 'createdAt' | 'updatedAt'>

// ============================================================================
// Names
// ============================================================================

/**
 * The names already taken in one kind, and a claim that hands back a free one
 * (the wanted name, or it with " (2)", " (3)" …) and marks it taken. `release`
 * frees an overwritten row's old name, which the overwrite replaces.
 */
function createNameClaims(noun: string, existingNames: string[], action: 'import' | 'restore') {
  const taken = new Set(existingNames.map(normalizeProfileName))
  return {
    claim(wanted: string, profileId?: string): string {
      const unique = makeUniqueProfileName(wanted, taken)
      if (unique !== wanted) {
        moduleLogger.debug(`Renamed profile on ${action} to avoid a name collision`, { kind: noun, profileId, from: wanted, to: unique })
      }
      taken.add(normalizeProfileName(unique))
      return unique
    },
    release(name: string): void {
      taken.delete(normalizeProfileName(name))
    },
  }
}

/** The row with the kind's seeding applied, logging the columns it filled in. */
function seeded<P extends DefaultableProfile, T extends { id?: string }>(
  base: ProfileKindBase<P>,
  row: T,
  source: 'bundle' | 'archive',
): T {
  if (!base.seedTransferred) return row
  // A row with some of the kind's columns left out is still that kind's row.
  const result = base.seedTransferred(row as unknown as Partial<P>) as unknown as T
  const filled = Object.keys(result).filter((column) => !(column in row))
  if (filled.length > 0) {
    moduleLogger.debug(`Seeded ${base.noun} columns the ${source} predates`, { profileId: row.id, seededColumns: filled })
  }
  return result
}

// ============================================================================
// Import
// ============================================================================

/** One row for the caller's insert policy (`insertUnderPolicy`'s per-row options). */
export interface ProfileRowInsert<P extends { id: string }> {
  kind: string
  label: string
  incomingId: string
  findExisting: () => Promise<P | null>
  create: (request: { id?: string; duplicate: boolean }) => Promise<{ id: string }>
  overwrite: { update: (existing: P) => Promise<unknown> }
}

export interface ProfileImportContext<P extends { id: string }> {
  repos: RepositoryContainer
  /** Named failures are pushed here. */
  warnings: string[]
  /**
   * Bring one row in under the import's insert policy (its conflict
   * strategy, preserved ids and id map); the caller counts the outcome.
   * Never throws.
   */
  insert: (row: ProfileRowInsert<P>) => Promise<void>
  /** Count a row that failed before it reached the policy (it could not be seeded). */
  noteFailed: () => void
}

/**
 * The profile columns a bundle carries: no id, owner, timestamps, key or
 * `isDefault`. An imported profile never arrives as the default (#512): a
 * created row is written with `isDefault: false`, and an overwrite leaves the
 * existing row's flag as it was, so an import can neither add a second
 * default nor take away the only one.
 */
function bundleFields<P extends TransferredProfile>(profile: P) {
  const { id: _id, userId: _userId, createdAt: _c, updatedAt: _u, apiKeyId: _key, isDefault: _default, ...fields } = profile
  if (_default) {
    moduleLogger.debug('Imported profile arrives as not default', { profileId: _id, name: profile.name })
  }
  return fields
}

/** Import one kind's bundle rows. Counts go through the context's insert. */
export async function importProfilesOfKind<P extends TransferredProfile>(
  base: ProfileKindBase<P>,
  rows: readonly P[],
  ctx: ProfileImportContext<P>,
): Promise<void> {
  const repo = base.repo(ctx.repos)
  const names = createNameClaims(base.noun, (await repo.findAll()).map((p) => p.name), 'import')
  moduleLogger.debug('Importing profiles', { kind: base.noun, rows: rows.length })

  for (const rawProfile of rows) {
    let profile: P
    try {
      // Inside the per-item guard: one item that fails to seed is named and
      // skipped, not the whole import (bug 105).
      profile = seeded(base, rawProfile, 'bundle')
    } catch (error) {
      ctx.noteFailed()
      ctx.warnings.push(`Failed to import ${base.noun} "${rawProfile.name}": ${publicErrorMessage(error)}`)
      moduleLogger.warn('A profile in the import could not be read', { kind: base.noun, error: getErrorMessage(error) })
      continue
    }
    const fields = bundleFields(profile)

    await ctx.insert({
      kind: base.noun,
      label: profile.name,
      incomingId: profile.id,
      findExisting: () => repo.findById(profile.id),
      create: ({ id, duplicate }) => repo.create(
        {
          ...fields,
          apiKeyId: null, // Don't restore API keys
          isDefault: false, // Never arrives as the default (#512)
          name: names.claim(duplicate ? `${fields.name} (imported)` : fields.name),
        } as unknown as NewRow<P>,
        id ? { id } : undefined
      ),
      overwrite: {
        update: async (existing) => {
          // The overwritten row's name is no longer taken by it.
          names.release(existing.name)
          // apiKeyId is left out of the patch: the existing key stays.
          return repo.update(existing.id, { ...fields, name: names.claim(fields.name) } as unknown as Partial<P>)
        },
      },
    })
  }
}

// ============================================================================
// Restore
// ============================================================================

export type ProfileRestoreMode = 'replace' | 'new-account'

export interface ProfileRestoreContext {
  repos: RepositoryContainer
  /**
   * Write one row under the restore's insert policy, counting the outcome;
   * a failure is named in the restore's warnings, never thrown.
   */
  restoreRow: (label: string, id: string, create: () => Promise<unknown>) => Promise<unknown>
  /** The archived row's own `createdAt` / `updatedAt`, as the repository's create options take them. */
  archivedTimestamps: (row: { createdAt?: unknown; updatedAt?: unknown }) => { createdAt?: string; updatedAt?: string }
}

/**
 * A restored profile's default flag (#512). Replace mode emptied the
 * destination first, so the archive's own flags stand; Import as New Data
 * (new-account) restores beside the instance's own profiles, which keep
 * their defaults, so nothing it brings arrives as the default.
 */
function restoredDefaultFlag(mode: ProfileRestoreMode, profile: { id: string; isDefault?: boolean }): { isDefault?: boolean } {
  if (mode !== 'new-account') return {}
  if (profile.isDefault) {
    moduleLogger.debug('Restored profile arrives as not default (new-account)', { profileId: profile.id })
  }
  return { isDefault: false }
}

/**
 * Restore one kind's backup rows, each under its archived id. Profile names
 * are unique within each kind (one unique index per table); pre-migration
 * backups can carry duplicate names, and merge restores can collide with
 * existing profiles, so every row claims a free name rather than letting the
 * constraint drop it. The taken set starts from what the destination already
 * holds (nothing, in replace mode) and grows as rows land.
 */
export async function restoreProfilesOfKind<P extends TransferredProfile>(
  base: ProfileKindBase<P>,
  rows: readonly P[],
  mode: ProfileRestoreMode,
  ctx: ProfileRestoreContext,
): Promise<void> {
  const repo = base.repo(ctx.repos)
  const names = createNameClaims(base.noun, (await repo.findAll()).map((p) => p.name), 'restore')
  moduleLogger.debug('Restoring profiles', { kind: base.noun, rows: rows.length, mode })

  for (const profile of rows) {
    await ctx.restoreRow(profile.name, profile.id, async () => {
      // apiKeyId is not restored: API keys are encrypted and can't be.
      const { createdAt: _c, updatedAt: _u, apiKeyId: _key, ...rawProfileData } = withoutLegacyOwner(profile)
      const profileData = seeded(base, rawProfileData, 'archive')
      const name = names.claim(profileData.name, profile.id)
      await repo.create(
        { ...profileData, ...restoredDefaultFlag(mode, profile), name, apiKeyId: null } as unknown as NewRow<P>,
        { id: profile.id, ...ctx.archivedTimestamps(profile) }
      )
    })
  }
}

// ============================================================================
// Key association
// ============================================================================

/** A profile linked to a key by association. */
export interface KeyAssociation {
  profileId: string
  profileName: string
  profileType: ProfileKind
  keyId: string
  keyLabel: string
}

export interface KeyAssociationOutcome {
  associations: KeyAssociation[]
  errors: string[]
}

export interface KeyOffer {
  /** Every stored key: a profile whose `apiKeyId` names none of them has no key. */
  stored: readonly ApiKey[]
  /** The key to give a profile of this provider, or null. */
  pick: (provider: string) => ApiKey | null
}

/**
 * Give each profile of one kind that needs a key and has none the key the
 * offer picks for its provider. One profile that fails is named in `errors`
 * and the rest continue. `logContext` names the caller in the log lines.
 */
export async function associateKeysOfKind<P extends TransferredProfile>(
  base: ProfileKindBase<P>,
  keys: KeyOffer,
  profiles: readonly P[],
  run: { repos: RepositoryContainer; logContext: string },
): Promise<KeyAssociationOutcome> {
  const outcome: KeyAssociationOutcome = { associations: [], errors: [] }
  const repo = base.repo(run.repos)

  for (const profile of profiles) {
    try {
      if (!storedProfileNeedsKey(profile, base)) {
        moduleLogger.debug('Profile needs no API key; not offered one', { context: run.logContext, kind: base.noun, profileId: profile.id })
        continue
      }
      if (profile.apiKeyId && keys.stored.some((key) => key.id === profile.apiKeyId)) continue
      const matchingKey = keys.pick(profile.provider)
      if (!matchingKey) continue

      stillThere(await repo.update(profile.id, { apiKeyId: matchingKey.id } as Partial<P>), 'The profile')
      outcome.associations.push({
        profileId: profile.id,
        profileName: profile.name,
        profileType: base.kind,
        keyId: matchingKey.id,
        keyLabel: matchingKey.label,
      })
      logger.info(`Auto-associated ${base.noun} with API key`, {
        context: run.logContext,
        profileId: profile.id,
        profileName: profile.name,
        keyId: matchingKey.id,
        keyLabel: matchingKey.label,
      })
    } catch (error) {
      const message = `Failed to auto-associate ${base.noun} "${profile.name}": ${publicErrorMessage(error)}`
      outcome.errors.push(message)
      logger.error(message, { context: run.logContext, profileId: profile.id }, toError(error))
    }
  }

  return outcome
}
