/**
 * Connection Profiles Repository
 *
 * Backend-agnostic repository for ConnectionProfile and ApiKey entities.
 * Works with SQLite through the database abstraction layer.
 * Manages connection profiles, API keys, and their relationships.
 */

import { logger } from '@/lib/logger';
import {
  ConnectionProfile,
  ApiKey,
  ApiKeySchema,
} from '@/lib/schemas/types';
import { CreateOptions } from './base.repository';
import { DefaultableProfileRepository } from './defaultable-profile.repository';
import { TypedQueryFilter, UpdateSpec } from '../interfaces';
import { getCollection, ensureCollection } from '../manager';
import { parseMerged, parseStored } from './stored-row';
import { acceptsSamplingParameters } from '@/lib/plugins/provider-validation';
import { withoutSamplingParameters } from '@/lib/llm/sampling-params';
import {
  counterIncrementsFor,
  PROFILE_USAGE_COUNTER_FIELD_NAMES,
  type UsageTally,
} from '@/lib/llm/profile-usage';
import type { UsageCategory } from '@/lib/schemas/llm-log.types';
import { publishRealtime } from '@/lib/realtime/bus';
import { apiKeys, connectionProfiles } from '../tables/settings';

/**
 * Drop the sampling keys from a parameters blob bound for a provider that
 * refuses them (`capabilities.samplingParameters: false`). Every profile write
 * passes through here, so an editor save, an auto-configure, an import or a
 * restore cannot put back what the provider would reject.
 */
function sanitizeParametersForProvider(
  provider: string,
  parameters: Record<string, unknown>,
  profileId?: string
): Record<string, unknown> {
  if (acceptsSamplingParameters(provider)) return parameters;
  const { parameters: cleaned, removed } = withoutSamplingParameters(parameters);
  if (removed.length > 0) {
    logger.debug('Stripped sampling parameters the provider does not accept', {
      context: 'ConnectionProfilesRepository',
      profileId,
      provider,
      removed,
    });
  }
  return cleaned;
}

/**
 * Connection Profiles Repository
 * Manages both ConnectionProfile and ApiKey entities. The name rule,
 * `findDefault` and `makeDefault` are the profile base's
 * ({@link DefaultableProfileRepository}); a failed finder read answers null,
 * as this repository's own `findDefault` did. The API-key methods stay here
 * (refactor 4.17 profile kernel, decision 18).
 */
export class ConnectionProfilesRepository extends DefaultableProfileRepository<ConnectionProfile> {
  constructor() {
    super(connectionProfiles, { noun: 'connection profile', onFinderFailure: 'null' });
  }

  // ============================================================================
  // CONNECTION PROFILE OPERATIONS
  // ============================================================================

  /**
   * Create a new connection profile
   * @param data The connection profile data (without id, createdAt, updatedAt)
   * @param options Optional CreateOptions to specify ID and createdAt (for sync)
   */
  async create(
    data: Omit<ConnectionProfile, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<ConnectionProfile> {
    return this.safeWrite(
      async () => {
        const profile = await this._create(
          data.parameters
            ? { ...data, parameters: sanitizeParametersForProvider(data.provider, data.parameters) }
            : data,
          options
        );

        logger.info('Connection profile created successfully', {
          profileId: profile.id,
          provider: data.provider,
        });

        return profile;
      },
      'Error creating connection profile',
      { name: data.name, provider: data.provider }
    );
  }

  /**
   * Update a connection profile
   */
  async update(id: string, data: Partial<ConnectionProfile>): Promise<ConnectionProfile | null> {
    return this.safeWrite(
      async () => {
        // A change of provider can make the stored parameters wrong even when
        // the patch does not carry them, so either field re-checks the blob.
        let patch = data;
        if (data.parameters !== undefined || data.provider !== undefined) {
          const existing = data.provider !== undefined && data.parameters !== undefined
            ? null
            : await this.readForUpdate(id);
          const provider = data.provider ?? existing?.provider;
          const parameters = data.parameters ?? existing?.parameters;
          // A damaged blob is not cleaned: the merged row is refused for it.
          if (provider && parameters && typeof parameters === 'object') {
            const cleaned = sanitizeParametersForProvider(provider, parameters, id);
            if (cleaned !== parameters) {
              patch = { ...data, parameters: cleaned };
            }
          }
        }

        const profile = await this._update(id, patch);

        if (profile) {
          logger.info('Connection profile updated successfully', { profileId: id });
        }

        return profile;
      },
      'Error updating connection profile',
      { profileId: id }
    );
  }

  /**
   * Delete a connection profile.
   *
   * Also releases the deleted profile from any *other* profile that had named
   * it as its fallback understudy. `fallbackProfileId` is deliberately not a
   * foreign key — `buildFallbackChain()` already drops a target it cannot
   * find, so a stale reference is harmless at call time — but leaving it in
   * the row is a lie the profile editor would then render as a dropdown
   * pointing at nothing.
   */
  async delete(id: string): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const result = await this._delete(id);

        if (result) {
          const releasedCount = await this.updateMany(
            { fallbackProfileId: id } as TypedQueryFilter<ConnectionProfile>,
            { fallbackProfileId: null }
          );

          logger.info('Connection profile deleted successfully', {
            profileId: id,
            fallbackReferencesCleared: releasedCount,
          });
        }

        return result;
      },
      'Error deleting connection profile',
      { profileId: id }
    );
  }

  // ============================================================================
  // USAGE COUNTERS
  // ============================================================================

  /**
   * The usage counters are patch-only: a whole-row `update` (the profile
   * editor's save, an auto-configure) rebuilds the row from a snapshot, and
   * would otherwise write back counts that calls made in the meantime had
   * already raised.
   */
  protected override patchOnlyFields(): readonly string[] {
    return PROFILE_USAGE_COUNTER_FIELD_NAMES;
  }

  /**
   * Add one call to a profile's chat or automatic ledger, atomically (`$inc`).
   * The only writer of the counters; reached from `accountLLMCall`
   * (lib/services/usage-accounting.service.ts).
   */
  async incrementUsage(
    profileId: string,
    category: UsageCategory,
    tally: UsageTally
  ): Promise<void> {
    const inc = counterIncrementsFor(category, tally);
    if (Object.keys(inc).length === 0) return;
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const result = await collection.updateOne(
          { id: profileId },
          { $inc: inc } as UpdateSpec<ConnectionProfile>
        );

        if (result.matchedCount === 0) {
          logger.warn('Connection profile not found for usage increment', {
            context: 'ConnectionProfilesRepository',
            profileId,
            category,
          });
          return;
        }
        logger.debug('Recorded connection profile usage', {
          context: 'ConnectionProfilesRepository',
          profileId,
          category,
          ...tally,
        });
      },
      'Error incrementing connection profile usage',
      { profileId, category, ...tally },
      undefined
    );
  }

  // ============================================================================
  // API KEY OPERATIONS
  // ============================================================================

  /**
   * Tell every open window that the API key list changed (#1098). The keys
   * bypass the profile base's writes, which announce themselves, so each key
   * write calls this once it has gone through. A no-op in the job child.
   */
  private announceApiKeys(change: 'created' | 'updated' | 'deleted', keyId: string): void {
    logger.debug('Announcing an API key change', { change, keyId });
    publishRealtime('apiKeys');
  }

  /**
   * Get the API keys collection. A failure is logged and named by the read or
   * the write that asked for it.
   */
  private async getApiKeysCollection() {
    // Ensure the API keys collection exists
    await ensureCollection(apiKeys.name, apiKeys.schema);
    // Get the API keys collection from the manager
    return getCollection<ApiKey>(apiKeys.name);
  }

  /** Every stored API key that validates; a row that does not is logged and left out. */
  private async readApiKeys(): Promise<ApiKey[]> {
    const collection = await this.getApiKeysCollection();
    const docs = await collection.find({});
    return docs
      .map((doc) => {
        const result = ApiKeySchema.safeParse(doc);
        if (!result.success) {
          logger.warn('API key validation failed', {
            keyId: (doc as any).id,
            error: result.error.message,
          });
          return null;
        }
        return result.data;
      })
      .filter((key) => key !== null) as ApiKey[];
  }

  /**
   * Get all API keys
   */
  async getApiKeys(): Promise<ApiKey[]> {
    return this.safeQuery(
      () => this.readApiKeys(),
      'Error finding API keys',
      {},
      []
    );
  }

  /**
   * Every stored API key, for a dedupe (the setup wizard's key reuse, #646):
   * a failed read throws rather than answering "no keys", which would store
   * a duplicate.
   */
  async getApiKeysOrThrow(): Promise<ApiKey[]> {
    return this.safeQuery(
      () => this.readApiKeys(),
      'Error finding API keys',
      {}
    );
  }

  /**
   * Find API key by ID
   */
  async findApiKeyById(id: string): Promise<ApiKey | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getApiKeysCollection();
        const doc = await collection.findOne({ id });

        if (!doc) {
          return null;
        }

        return parseStored('api_keys', doc, (stored) => ApiKeySchema.parse(stored));
      },
      'Error finding API key by ID',
      { keyId: id },
      null
    );
  }

  /**
   * Create a new API key (its legacy owner column is filled at insert)
   */
  async createApiKey(
    data: Omit<ApiKey, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<ApiKey> {
    return this.safeWrite(
      async () => {
        const id = this.generateId();
        const now = this.getCurrentTimestamp();

        const apiKey: ApiKey = {
          ...data,
          id,
          createdAt: now,
          updatedAt: now,
        };

        const validated = ApiKeySchema.parse(apiKey);

        const collection = await this.getApiKeysCollection();
        await collection.insertOne(validated);

        logger.info('API key created successfully', {
          keyId: id,
          label: data.label,
          provider: data.provider,
        });
        this.announceApiKeys('created', id);

        return validated;
      },
      'Error creating API key',
      { label: data.label, provider: data.provider }
    );
  }

  /**
   * Write a patch to a key's row, without announcing it. `matched` is false
   * when the row went away between the read and the write.
   */
  private async patchApiKey(
    id: string,
    data: Partial<ApiKey>
  ): Promise<{ key: ApiKey; matched: boolean } | null> {
    // The rule of the base's `_update`, on this table: a strict, unvalidated
    // read, and a merged row that must be valid.
    const collection = await this.getApiKeysCollection();
    const existing = await this.safeQuery(() => collection.findOne({ id }), 'Error reading the API key to update', { keyId: id });
    if (!existing) {
      logger.warn('API key not found for update', { keyId: id });
      return null;
    }

    const now = this.getCurrentTimestamp();
    const updated = {
      ...existing,
      ...data,
      id: existing.id, // Preserve ID
      createdAt: existing.createdAt, // Preserve creation timestamp
      updatedAt: now,
    };

    const validated = parseMerged('api_keys', { stored: existing, patch: data, merged: updated }, (row) => ApiKeySchema.parse(row));

    const result = await collection.updateOne(
      { id },
      { $set: validated } as UpdateSpec<ApiKey>
    );

    logger.info('API key updated successfully', {
      keyId: id,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
    });

    return { key: validated, matched: result.matchedCount > 0 };
  }

  /**
   * Update an API key
   */
  async updateApiKey(id: string, data: Partial<ApiKey>): Promise<ApiKey | null> {
    return this.safeWrite(
      async () => {
        const patched = await this.patchApiKey(id, data);
        if (patched?.matched) this.announceApiKeys('updated', id);
        return patched?.key ?? null;
      },
      'Error updating API key',
      { keyId: id }
    );
  }

  /**
   * Delete an API key
   */
  async deleteApiKey(id: string): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const collection = await this.getApiKeysCollection();
        const result = await collection.deleteOne({ id });

        if (result.deletedCount === 0) {
          logger.warn('API key not found for deletion', { keyId: id });
          return false;
        }

        logger.info('API key deleted successfully', {
          keyId: id,
          deletedCount: result.deletedCount,
        });
        this.announceApiKeys('deleted', id);

        return true;
      },
      'Error deleting API key',
      { keyId: id }
    );
  }

  /**
   * Update API key last used timestamp. Like the profiles' usage counters, a
   * use publishes no realtime hint: a caller on the model-call path would
   * otherwise send one with every call.
   */
  async recordApiKeyUsage(id: string): Promise<ApiKey | null> {
    return this.safeWrite(
      async () => (await this.patchApiKey(id, { lastUsed: this.getCurrentTimestamp() }))?.key ?? null,
      'Error recording API key usage',
      { keyId: id }
    );
  }
}
