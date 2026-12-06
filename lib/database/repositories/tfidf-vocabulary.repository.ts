/**
 * TF-IDF Vocabulary Repository
 *
 * Repository for managing TF-IDF vocabulary records used by the
 * built-in embedding provider. Each BUILTIN embedding profile has
 * one vocabulary record that stores the fitted vocabulary, IDF weights,
 * and statistics.
 */

import { logger } from '@/lib/logger';
import { TfidfVocabulary, TfidfVocabularySchema } from '@/lib/schemas/types';
import { AbstractBaseRepository, CreateOptions } from './base.repository';

/**
 * TF-IDF Vocabulary Repository
 *
 * Manages vocabulary storage for the built-in TF-IDF embedding provider.
 */
export class TfidfVocabularyRepository extends AbstractBaseRepository<TfidfVocabulary> {
  constructor() {
    super('tfidf_vocabularies', TfidfVocabularySchema);
  }

  // ============================================================================
  // CRUD OPERATIONS
  // ============================================================================

  /**
   * Find a vocabulary by ID
   */
  async findById(id: string): Promise<TfidfVocabulary | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return await collection.findOne({ id });
      },
      'Error finding TF-IDF vocabulary by ID',
      { context: 'TfidfVocabularyRepository.findById', id },
      null
    );
  }

  /**
   * Find all vocabularies
   */
  async findAll(): Promise<TfidfVocabulary[]> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return await collection.find({});
      },
      'Error finding all TF-IDF vocabularies',
      { context: 'TfidfVocabularyRepository.findAll' },
      []
    );
  }

  /**
   * Find vocabulary by embedding profile ID
   */
  async findByProfileId(profileId: string): Promise<TfidfVocabulary | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return await collection.findOne({ profileId });
      },
      'Error finding TF-IDF vocabulary by profile ID',
      { context: 'TfidfVocabularyRepository.findByProfileId', profileId },
      null
    );
  }

  /**
   * Create a new vocabulary record
   */
  async create(
    data: Omit<TfidfVocabulary, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<TfidfVocabulary> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const vocabulary: TfidfVocabulary = {
          id: options?.id || this.generateId(),
          ...data,
          createdAt: options?.createdAt || now,
          updatedAt: now,
        };

        const validated = this.validate(vocabulary);
        await collection.insertOne(validated);

        logger.info('TF-IDF vocabulary created', {
          context: 'TfidfVocabularyRepository.create',
          id: validated.id,
          profileId: data.profileId,
          userId: data.userId,
          vocabularySize: data.vocabularySize,
        });

        return validated;
      },
      'Error creating TF-IDF vocabulary',
      { context: 'TfidfVocabularyRepository.create', profileId: data.profileId, userId: data.userId }
    );
  }

  /**
   * Update a vocabulary record
   */
  async update(id: string, data: Partial<TfidfVocabulary>): Promise<TfidfVocabulary | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        // Remove immutable fields
        const updateData = { ...data };
        delete updateData.id;
        delete updateData.createdAt;

        const result = await collection.updateOne(
          { id },
          { $set: { ...updateData, updatedAt: now } }
        );

        if (result.modifiedCount === 0) {
          return null;
        }

        logger.info('TF-IDF vocabulary updated', {
          context: 'TfidfVocabularyRepository.update',
          id,
          updatedFields: Object.keys(updateData),
        });

        return this.findById(id);
      },
      'Error updating TF-IDF vocabulary',
      { context: 'TfidfVocabularyRepository.update', id }
    );
  }

  /**
   * Upsert a vocabulary record (create or update by profile ID). The read is
   * strict and a lost race on the `profileId` unique constraint resolves to
   * the winning row (#414).
   */
  async upsertByProfileId(
    profileId: string,
    data: Omit<TfidfVocabulary, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<TfidfVocabulary> {
    const { row, created } = await this.upsertByKey({
      key: { profileId },
      find: () => this.findByProfileIdStrict(profileId),
      create: () => ({ ...data, profileId }),
      update: () => ({ ...data, profileId }),
    });
    logger.debug('TF-IDF vocabulary saved', {
      context: 'TfidfVocabularyRepository.upsertByProfileId',
      profileId,
      vocabularyId: row.id,
      created,
    });
    return row;
  }

  /**
   * {@link findByProfileId} without the fallback: null only when the profile
   * has no vocabulary; a failed read throws. Unvalidated, like the other reads
   * here, so a row an older build wrote can still be found and refitted.
   */
  private async findByProfileIdStrict(profileId: string): Promise<TfidfVocabulary | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return (await collection.findOne({ profileId })) ?? null;
      },
      'Error finding TF-IDF vocabulary by profile ID (strict)',
      { context: 'TfidfVocabularyRepository.findByProfileIdStrict', profileId }
    );
  }
}
