/**
 * Provider Models Repository
 *
 * Backend-agnostic repository for Provider Model entities.
 * Works with SQLite through the database abstraction layer.
 * Manages the global cache of available models per provider.
 * This is a system-wide collection, not user-scoped.
 */

import { logger } from '@/lib/logger';
import { ProviderModelSchema, type ProviderModel, type ModelType } from '@/lib/schemas/types';
import { AbstractBaseRepository } from './base.repository';
import { TypedQueryFilter } from '../interfaces';

/**
 * Provider Models Repository
 * Implements CRUD operations for provider models with custom filtering methods.
 */
export class ProviderModelsRepository extends AbstractBaseRepository<ProviderModel> {
  constructor() {
    super('provider_models', ProviderModelSchema);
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
   * Find a specific model by provider, modelId, and model type
   */
  async findByProviderAndModelId(
    provider: string,
    modelId: string,
    modelType: ModelType = 'chat',
    baseUrl?: string
  ): Promise<ProviderModel | null> {
    return this.safeQuery(
      async () => {
        const query: Record<string, unknown> = { provider, modelId, modelType };
        if (baseUrl) {
          query.baseUrl = baseUrl;
        }

        const model = await this.findOneByFilter(query as TypedQueryFilter<ProviderModel>);

        if (!model) {
          return null;
        }
        return model;
      },
      'Error finding provider model by provider and modelId',
      { provider, modelId, modelType, baseUrl },
      null
    );
  }

  /**
   * Upsert a model (create or update based on provider + modelType + modelId + baseUrl)
   */
  async upsertModel(
    data: Omit<ProviderModel, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<ProviderModel> {
    return this.safeQuery(
      async () => {
        // Check if model exists
        // Convert null to undefined for the baseUrl parameter
        const existing = await this.findByProviderAndModelId(
          data.provider,
          data.modelId,
          data.modelType ?? 'chat',
          data.baseUrl ?? undefined
        );

        if (existing) {
          const updated = await this.update(existing.id, data);
          if (!updated) {
            throw new Error('Failed to update existing provider model');
          }
          return updated;
        }

        // Create new model
        return await this.create(data);
      },
      'Error upserting provider model',
      { provider: data.provider, modelId: data.modelId, modelType: data.modelType, baseUrl: data.baseUrl }
    );
  }

  /**
   * Bulk upsert models for a provider (used when fetching model list)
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
  ): Promise<{ created: number; updated: number }> {
    return this.safeQuery(
      async () => {
        let created = 0;
        let updated = 0;

        for (const modelData of models) {
          try {
            const existingBefore = await this.findByProviderAndModelId(
              provider,
              modelData.modelId,
              modelType,
              baseUrl
            );

            await this.upsertModel({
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

            // Determine if it was created or updated
            if (existingBefore) {
              updated++;
            } else {
              created++;
            }
          } catch (modelError) {
            logger.warn('Failed to upsert individual model', {
              provider,
              modelId: modelData.modelId,
              modelType,
              error: modelError instanceof Error ? modelError.message : String(modelError),
            });
          }
        }

        logger.info('Bulk upsert completed for provider', {
          provider,
          modelType,
          baseUrl,
          totalModels: models.length,
          created,
          updated,
        });

        return { created, updated };
      },
      'Error bulk upserting models for provider',
      { provider, modelType, baseUrl, modelCount: models.length }
    );
  }
}
