/**
 * Prompt Templates Repository
 *
 * Backend-agnostic repository for PromptTemplate entities.
 * Works with SQLite through the database abstraction layer.
 * Manages PromptTemplate entities including built-in sample prompts and user-created templates.
 */

import { logger } from '@/lib/logger';
import { PromptTemplate, PromptTemplateSchema } from '@/lib/schemas/types';
import { AbstractBaseRepository } from './base.repository';
import { TypedQueryFilter } from '../interfaces';
import { systemPromptRegistry } from '@/lib/plugins/system-prompt-registry';
import { loadSamplePrompts } from '@/lib/prompts/sample-prompts-loader';

/**
 * Prompt Templates Repository
 * Implements CRUD operations for prompt templates including built-in sample prompts.
 * Uses AbstractBaseRepository since PromptTemplate has optional userId (null for built-in).
 */
export class PromptTemplatesRepository extends AbstractBaseRepository<PromptTemplate> {
  private seedingPromise: Promise<void> | null = null;

  constructor() {
    super('prompt_templates', PromptTemplateSchema);
  }

  // ============================================================================
  // SEEDING OPERATIONS
  // ============================================================================

  /**
   * Reconcile the built-in prompt rows with the shipped prompts: insert the
   * missing, refresh the changed, prune the retired.
   *
   * Never called from a read. It runs once per process from `seedInitialData`
   * (after the system-prompt registry is initialized), and again from the
   * plugin install / uninstall routes when the registry is rebuilt. Parent
   * process only: it writes, and the job child's connection is read-only.
   */
  async seedSamplePrompts(): Promise<void> {
    logger.debug('Seeding built-in prompt templates');
    if (this.seedingPromise) {
      return this.seedingPromise;
    }

    this.seedingPromise = this._doSeedSamplePrompts();
    try {
      await this.seedingPromise;
    } finally {
      this.seedingPromise = null;
    }
  }

  private async _doSeedSamplePrompts(): Promise<void> {
    return this.safeQuery(
      async () => {
        // Primary source: system prompt plugin registry
        const registryPrompts = systemPromptRegistry.isInitialized()
          ? systemPromptRegistry.getAll()
          : [];

        if (registryPrompts.length > 0) {
          for (const prompt of registryPrompts) {
            await this.upsertBuiltInPrompt(prompt, 'plugin');
          }
          await this.pruneRetiredBuiltIns(new Set(registryPrompts.map((p) => p.name)));
          return;
        }

        // Fallback: load from filesystem (legacy prompts/ directory)
        const samplePrompts = await loadSamplePrompts();
        for (const sample of samplePrompts) {
          await this.upsertBuiltInPrompt(sample, 'filesystem');
        }
      },
      'Error seeding sample prompts',
      {},
      undefined
    );
  }

  /**
   * Remove built-in rows whose prompt is no longer shipped.
   *
   * Built-ins cannot be edited, deleted or tagged by the user, and a row whose
   * source file is gone would never refresh again, so a retired prompt (e.g.
   * MODERN_GENERAL, replaced by MODERN_ROLEPLAY in 4.13) would otherwise sit on
   * the shelf as an untouchable stale copy. Runs only after a successful
   * registry seed with at least one prompt, so a plugin that failed to load
   * can never empty the shelf. Copies the user imported into a character or
   * made with "Copy as New" are not built-in rows and are never touched; no
   * schema stores a prompt-template id.
   */
  private async pruneRetiredBuiltIns(shippedNames: ReadonlySet<string>): Promise<void> {
    const collection = await this.getCollection();
    const builtIns = await collection.find({ isBuiltIn: true } as TypedQueryFilter<PromptTemplate>);
    let removed = 0;
    for (const row of builtIns) {
      if (shippedNames.has(row.name)) continue;
      await collection.deleteOne({ id: row.id } as TypedQueryFilter<PromptTemplate>);
      removed++;
      logger.info('Retired built-in prompt template removed', {
        templateId: row.id,
        name: row.name,
      });
    }
    logger.debug('Built-in prompt templates pruned', {
      builtInCount: builtIns.length,
      shippedCount: shippedNames.size,
      removed,
    });
  }

  /**
   * Insert a built-in prompt template, or bring an existing built-in row up to
   * date with the shipped text. Built-ins are read-only to the user (their
   * edits go to copies), so the shipped source is authoritative. Characters
   * that imported a template hold their own copy and are never touched here.
   */
  private async upsertBuiltInPrompt(
    prompt: { name: string; content: string; category: string; modelHint: string },
    source: 'plugin' | 'filesystem'
  ): Promise<void> {
    const collection = await this.getCollection();
    const description = `${prompt.category} prompt optimized for ${prompt.modelHint} models`;
    const now = this.getCurrentTimestamp();

    const existing = await collection.findOne({
      name: prompt.name,
      isBuiltIn: true,
    });

    if (!existing) {
      const id = this.generateId();
      const newTemplate: PromptTemplate = {
        id,
        userId: null,
        name: prompt.name,
        content: prompt.content,
        description,
        isBuiltIn: true,
        category: prompt.category,
        modelHint: prompt.modelHint,
        tags: [],
        createdAt: now,
        updatedAt: now,
      };

      const validated = this.validate(newTemplate);
      await collection.insertOne(validated);

      logger.info('Sample prompt template seeded', {
        templateId: id,
        name: prompt.name,
        source,
        modelHint: prompt.modelHint,
        category: prompt.category,
      });
      return;
    }

    if (
      existing.content === prompt.content &&
      existing.description === description &&
      existing.category === prompt.category &&
      existing.modelHint === prompt.modelHint
    ) {
      return;
    }

    await collection.updateOne(
      { id: existing.id },
      {
        $set: {
          content: prompt.content,
          description,
          category: prompt.category,
          modelHint: prompt.modelHint,
          updatedAt: now,
        },
      }
    );

    logger.info('Built-in prompt template refreshed from shipped text', {
      templateId: existing.id,
      name: prompt.name,
      source,
    });
  }

  // ============================================================================
  // PROMPT TEMPLATE OPERATIONS
  // ============================================================================

  /**
   * Find a prompt template by ID
   */
  async findById(id: string): Promise<PromptTemplate | null> {
    return this.safeQuery(
      async () => {
        return this._findById(id);
      },
      'Error finding prompt template by ID',
      { templateId: id },
      null
    );
  }

  /**
   * Find all prompt templates
   */
  async findAll(): Promise<PromptTemplate[]> {
    return this.safeQuery(
      async () => {
        const templates = await this._findAll();
        return templates;
      },
      'Error finding all prompt templates',
      {},
      []
    );
  }

  /**
   * Find prompt templates by user ID (user-created templates only)
   */
  async findByUserId(userId: string): Promise<PromptTemplate[]> {
    return this.safeQuery(
      () => this.findByFilter({ userId }),
      'Error finding prompt templates by user ID',
      { userId },
      []
    );
  }

  /**
   * Find all templates available to a user (built-in + user's own templates)
   */
  async findAllForUser(userId: string): Promise<PromptTemplate[]> {
    return this.safeQuery(
      async () => {
        const templates = await this.findByFilter({
          $or: [
            { isBuiltIn: true },
            { userId },
          ],
        } as TypedQueryFilter<PromptTemplate>);
        return templates;
      },
      'Error finding all prompt templates for user',
      { userId },
      []
    );
  }

  /**
   * Find prompt template by name for a specific user
   */
  async findByName(userId: string, name: string): Promise<PromptTemplate | null> {
    return this.safeQuery(
      () => this.findOneByFilter({ userId, name }),
      'Error finding prompt template by name',
      { userId, name },
      null
    );
  }

  /**
   * Update a prompt template
   * Note: Built-in templates cannot be updated
   */
  async update(id: string, data: Partial<PromptTemplate>): Promise<PromptTemplate | null> {
    return this.safeQuery(
      async () => {
        const existing = await this.findById(id);
        if (!existing) {
          logger.warn('Prompt template not found for update', { templateId: id });
          return null;
        }

        // Prevent updating built-in templates
        if (existing.isBuiltIn) {
          logger.warn('Cannot update built-in prompt template', { templateId: id });
          return null;
        }

        const updated = await this._update(id, data);

        if (updated) {
          logger.info('Prompt template updated successfully', {
            templateId: id,
          });
        }

        return updated;
      },
      'Error updating prompt template',
      { templateId: id }
    );
  }

  /**
   * Delete a prompt template
   * Note: Built-in templates cannot be deleted
   */
  async delete(id: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const existing = await this.findById(id);
        if (!existing) {
          logger.warn('Prompt template not found for deletion', { templateId: id });
          return false;
        }

        // Prevent deleting built-in templates
        if (existing.isBuiltIn) {
          logger.warn('Cannot delete built-in prompt template', { templateId: id });
          return false;
        }

        const result = await this._delete(id);

        if (result) {
          logger.info('Prompt template deleted successfully', {
            templateId: id,
          });
        }

        return result;
      },
      'Error deleting prompt template',
      { templateId: id }
    );
  }
}
