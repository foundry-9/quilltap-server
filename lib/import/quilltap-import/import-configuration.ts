/**
 * Importers for the configuration-shaped export types: prompt templates,
 * the provider model catalogue, plugin configuration, and instance settings.
 *
 * These carry setup rather than content, so they behave a little differently
 * from the entity importers: nothing references them by id, and the last three
 * upsert by natural key instead of minting rows. Instance settings name other
 * rows themselves, and are matched to this instance's by name.
 *
 * @module import/quilltap-import/import-configuration
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { writeImportedInstanceSetting } from '@/lib/instance-settings';
import { createInstanceSettingNameIndex } from '@/lib/export/instance-setting-names';
import type { PromptTemplate, ProviderModel } from '@/lib/schemas/types';
import type { ExportedPluginConfig, ExportedInstanceSetting } from '@/lib/export/types';
import type { ImportOptions, ImportCounts } from './types';
import { planInstanceSettingImport } from './instance-setting-plan';
import { withoutLegacyOwner } from '@/lib/database/legacy-owner-columns';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

/**
 * Prompt templates, mirroring the roleplay-template importer. Built-ins never
 * appear in an archive (the writer filters them), so every row here is
 * user-created. Dedup is by name, which is what a user recognises.
 */
export async function importPromptTemplates(
  userId: string,
  templates: PromptTemplate[],
  options: ImportOptions,
  warnings: string[]
): Promise<ImportCounts> {
  const globalRepos = getRepositories();
  let imported = 0;
  let skipped = 0;

  moduleLogger.debug('Importing prompt templates', {
    userId,
    count: templates.length,
    conflictStrategy: options.conflictStrategy,
  });

  for (const template of templates) {
    try {
      const existing = await globalRepos.promptTemplates.findUserCreatedByName(template.name);

      if (existing) {
        if (options.conflictStrategy === 'skip') {
          skipped++;
          continue;
        }
        if (options.conflictStrategy === 'overwrite') {
          await globalRepos.promptTemplates.delete(existing.id);
        }
      }

      const {
        id: _id,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        ...templateData
      } = withoutLegacyOwner(template);

      await globalRepos.promptTemplates.create({
        ...templateData,
        ...(existing && options.conflictStrategy === 'duplicate' && {
          name: `${template.name} (imported)`,
        }),
      });
      imported++;
    } catch (error) {
      warnings.push(
        `Failed to import prompt template "${template.name}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      moduleLogger.warn('Failed to import prompt template', {
        templateId: template.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  moduleLogger.debug('Prompt template import complete', { userId, imported, skipped });
  return { imported, skipped };
}

/**
 * The provider model catalogue.
 *
 * A **regenerable cache**: every row here is normally minted by a live refetch
 * from the provider (`/api/v1/models`), and the next refetch supersedes
 * whatever an import wrote. Importing it is a convenience for offline /
 * air-gapped instances, not a source of truth. Upsert by (provider, modelId)
 * with ids and timestamps stripped — nothing references a model row by id.
 */
export async function importProviderModels(
  models: ProviderModel[],
  warnings: string[]
): Promise<ImportCounts> {
  const globalRepos = getRepositories();
  let imported = 0;
  let skipped = 0;

  moduleLogger.debug('Importing provider models', { count: models.length });

  for (const model of models) {
    try {
      const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...modelData } = model;
      await globalRepos.providerModels.upsertModel(modelData);
      imported++;
    } catch (error) {
      warnings.push(
        `Failed to import provider model "${model.modelId}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      moduleLogger.warn('Failed to import provider model', {
        modelId: model.modelId,
        error: error instanceof Error ? error.message : String(error),
      });
      skipped++;
    }
  }

  moduleLogger.debug('Provider model import complete', { imported, skipped });
  return { imported, skipped };
}

/**
 * Plugin configuration.
 *
 * `upsertForPlugin` **merges** into any existing config, which is exactly
 * what we want: the exporter redacts password-typed keys, so a redacted key
 * simply doesn't overwrite whatever secret this instance already holds.
 *
 * `_redactedKeys` is surfaced as an import warning so the user knows which
 * secrets they have to re-enter by hand.
 */
export async function importPluginConfigs(
  userId: string,
  configs: ExportedPluginConfig[],
  warnings: string[]
): Promise<ImportCounts> {
  const globalRepos = getRepositories();
  let imported = 0;
  let skipped = 0;

  moduleLogger.debug('Importing plugin configs', { userId, count: configs.length });

  for (const config of configs) {
    try {
      await globalRepos.pluginConfigs.upsertForPlugin(config.pluginName, config.config as Record<string, unknown>, config.enabled);
      imported++;

      const redacted = config._redactedKeys ?? [];
      if (redacted.length > 0) {
        warnings.push(
          redacted.includes('*')
            ? `Plugin "${config.pluginName}" was exported without its settings because its manifest ` +
                'was unavailable; re-enter them on this instance.'
            : `Plugin "${config.pluginName}" was imported without these secret settings: ` +
                `${redacted.join(', ')}. Re-enter them on this instance.`
        );
      }
    } catch (error) {
      warnings.push(
        `Failed to import plugin config for "${config.pluginName}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      moduleLogger.warn('Failed to import plugin config', {
        pluginName: config.pluginName,
        error: error instanceof Error ? error.message : String(error),
      });
      skipped++;
    }
  }

  moduleLogger.debug('Plugin config import complete', { userId, imported, skipped });
  return { imported, skipped };
}

/**
 * Instance settings — the "move my setup" import (refactor 4.17 spec 6,
 * §5.5). Each archived setting goes through `planInstanceSettingImport`: a
 * key that does not move between instances is skipped, a value its schema
 * refuses is skipped with a warning, and the ids inside a value are swapped
 * for the receiving instance's rows of the same name, or cleared with a
 * warning to import profiles first. The value then overwrites the receiving
 * instance's own: that is the point of the type, so the conflict strategy
 * does not apply.
 */
export async function importInstanceSettings(
  userId: string,
  settings: ExportedInstanceSetting[],
  warnings: string[]
): Promise<ImportCounts> {
  let imported = 0;
  let skipped = 0;
  const names = createInstanceSettingNameIndex(userId);

  moduleLogger.debug('Importing instance settings', { userId, count: settings.length });

  for (const setting of settings) {
    try {
      const plan = await planInstanceSettingImport(setting, names);
      if (plan.action === 'skip') {
        skipped++;
        continue;
      }
      if (plan.action === 'invalid') {
        warnings.push(plan.warning);
        skipped++;
        continue;
      }
      await writeImportedInstanceSetting(plan.key, plan.value);
      warnings.push(...plan.warnings);
      imported++;
      moduleLogger.debug('Imported instance setting', { key: setting.key, warnings: plan.warnings.length });
    } catch (error) {
      warnings.push(
        `Failed to import instance setting "${setting.key}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      moduleLogger.warn('Failed to import instance setting', {
        key: setting.key,
        error: error instanceof Error ? error.message : String(error),
      });
      skipped++;
    }
  }

  moduleLogger.debug('Instance setting import complete', { imported, skipped });
  return { imported, skipped };
}
