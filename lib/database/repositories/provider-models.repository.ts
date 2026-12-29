/**
 * Provider Models Repository
 *
 * Backend-agnostic repository for Provider Model entities.
 * Works with SQLite through the database abstraction layer.
 * Manages the global cache of available models per provider.
 * This is a system-wide collection, not user-scoped.
 */

import { logger } from '@/lib/logger';
import { type ProviderModel, type ModelType } from '@/lib/schemas/types';
import { AbstractBaseRepository, type UpsertByKeyResult } from './base.repository';
import { TypedQueryFilter } from '../interfaces';
import { getErrorMessage } from '@/lib/error-utils';
import { providerModels } from '../tables/settings';

/**
 * Provider Models Repository
 * Implements CRUD operations for provider models with custom filtering methods.
 */
export class ProviderModelsRepository extends AbstractBaseRepository<ProviderModel> {
  constructor() {
    super(providerModels);
  }

  // ============================================================================
  // CUSTOM METHODS
  // ============================================================================

  /**
   * Find all models for a specific provider (optionally filtered by model type)
   */
  async findByProvider(provider: string, modelType?: ModelType): Promise<ProviderModel[]> {
    return this.safeQuery(
      async () => {
        const query: Record<string, unknown> = { provider };
        if (modelType) {
          query.modelType = modelType;
        }

        return await this.findByFilter(query as TypedQueryFilter<ProviderModel>);
      },
      'Error finding provider models by provider',
      { provider, modelType },
      []
    );
  }

  /**
   * Find a specific model by its key: provider, model id, model type and base
   * URL. The base URL is part of the key — a model fetched from a local
   * server's address is a different row from the same model id fetched
   * without one — so a missing base URL matches only a row stored without
   * one, never any row of that model id (#414).
   */
  async findByProviderAndModelId(
    provider: string,
    modelId: string,
    modelType: ModelType = 'chat',
    baseUrl?: string | null
  ): Promise<ProviderModel | null> {
    const key = modelKey(provider, modelId, modelType, baseUrl);
    return this.safeQuery(
      async () => (await this.findOneByFilter(key as TypedQueryFilter<ProviderModel>)) ?? null,
      'Error finding provider model by provider and modelId',
      key,
      null
    );
  }

  /**
   * Upsert a model by its key (provider + modelType + modelId + baseUrl). An
   * empty base URL is stored as none, the way the unique index compares it.
   */
  async upsertModel(
    data: Omit<ProviderModel, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<ProviderModel> {
    return (await this.upsertModelByKey(data)).row;
  }

  /**
   * Save a provider's fetched model list as the whole of what it offers:
   * every listed model is upserted, and a saved row for the same provider,
   * model type and base URL that the list does not name is removed (#1086).
   * Pass a complete list, never a page or a selection of one.
   *
   * An empty list removes nothing. That is what keeps the saved rows through an
   * outage, so a provider that cannot fetch its list must answer `[]` or throw,
   * never a built-in list; `chat-model-list-failure.test.ts` holds the bundled
   * ones to it. Rows are not saved per key, so where two keys see different
   * models the last list saved stands.
   */
  async upsertModelsForProvider(
    provider: string,
    models: Array<{
      modelId: string;
      displayName?: string;
      contextWindow?: number;
      maxOutputTokens?: number;
      deprecated?: boolean;
      experimental?: boolean;
    }>,
    modelType: ModelType = 'chat',
    baseUrl?: string
  ): Promise<{ created: number; updated: number; removed: number }> {
    let created = 0;
    let updated = 0;

    for (const modelData of models) {
      try {
        const result = await this.upsertModelByKey({
          provider,
          modelId: modelData.modelId,
          modelType,
          displayName: modelData.displayName || modelData.modelId,
          baseUrl: baseUrl || null,
          contextWindow: modelData.contextWindow || null,
          maxOutputTokens: modelData.maxOutputTokens || null,
          deprecated: modelData.deprecated || false,
          experimental: modelData.experimental || false,
        });
        if (result.created) {
          created++;
        } else {
          updated++;
        }
      } catch (modelError) {
        logger.warn('Failed to upsert individual model', {
          provider,
          modelId: modelData.modelId,
          modelType,
          error: getErrorMessage(modelError),
        });
      }
    }

    const removed = await this.removeUnlisted(
      provider,
      models.map((m) => m.modelId),
      modelType,
      baseUrl
    );

    logger.info('Bulk upsert completed for provider', {
      provider,
      modelType,
      baseUrl,
      totalModels: models.length,
      created,
      updated,
      removed,
    });

    return { created, updated, removed };
  }

  /**
   * Remove the saved rows of one provider, model type and base URL whose model
   * is not in `listedIds`. The ids are the list as fetched, so a model whose
   * upsert failed keeps the row it had. A failed delete is logged and counts as
   * none removed; the refreshed rows stand.
   */
  private async removeUnlisted(
    provider: string,
    listedIds: string[],
    modelType: ModelType,
    baseUrl?: string
  ): Promise<number> {
    if (listedIds.length === 0) {
      logger.debug('Empty model list; saved provider models kept', { provider, modelType, baseUrl });
      return 0;
    }

    try {
      return await this.deleteMany({
        provider,
        modelType,
        baseUrl: baseUrl || null,
        modelId: { $nin: listedIds },
      } as TypedQueryFilter<ProviderModel>);
    } catch (error) {
      logger.warn('Failed to remove provider models no longer listed', {
        provider,
        modelType,
        baseUrl,
        error: getErrorMessage(error),
      });
      return 0;
    }
  }

  /** The upsert behind both public entry points, saying whether it created the row. */
  private async upsertModelByKey(
    data: Omit<ProviderModel, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<UpsertByKeyResult<ProviderModel>> {
    const key = modelKey(data.provider, data.modelId, data.modelType ?? 'chat', data.baseUrl);
    const row = { ...data, modelType: key.modelType, baseUrl: key.baseUrl };
    return this.upsertByKey({
      key,
      create: () => row,
      update: () => row,
    });
  }
}

/**
 * A model's key as the unique index compares it: provider, model type, model
 * id and base URL, with an empty or missing base URL as none.
 */
function modelKey(provider: string, modelId: string, modelType: ModelType, baseUrl?: string | null) {
  return { provider, modelType, modelId, baseUrl: baseUrl || null };
}
