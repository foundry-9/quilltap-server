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

import { isDeepStrictEqual } from 'node:util';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { persistPluginEnablement } from '@/lib/plugins/enablement';
import { pluginRegistry } from '@/lib/plugins/registry';
import { reloadPlugins } from '@/lib/plugins/loader';
import { writeImportedInstanceSetting } from '@/lib/instance-settings';
import { createInstanceSettingNameIndex } from '@/lib/export/instance-setting-names';
import type { PromptTemplate, ProviderModel } from '@/lib/schemas/types';
import type { ExportedPluginConfig, ExportedInstanceSetting } from '@/lib/export/types';
import { countsFrom, type ImportOptions, type ImportCounts } from './types';
import { planInstanceSettingImport } from './instance-setting-plan';
import { withoutLegacyOwner } from '@/lib/database/legacy-owner-columns';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

/**
 * Prompt templates, mirroring the roleplay-template importer. Built-ins never
 * appear in an archive (the writer filters them), so every row here is
 * user-created. Dedup is by name, which is what a user recognises; nothing
 * names a prompt template by id, so a created one always gets a fresh id.
 */
export async function importPromptTemplates(
  templates: PromptTemplate[],
  options: ImportOptions,
  warnings: string[]
): Promise<ImportCounts> {
  const { promptTemplates } = getRepositories();
  const tally = new OutcomeTally();

  moduleLogger.debug('Importing prompt templates', {
    count: templates.length,
    conflictStrategy: options.conflictStrategy,
  });

  for (const template of templates) {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, isBuiltIn: _builtIn, ...carried } =
      withoutLegacyOwner(template);
    // The whole template: a field the file lacks is cleared on the row an
    // overwrite writes onto, and content it lacks is refused, not left as it was.
    const templateData = {
      description: null, category: null, modelHint: null, ...carried, content: template.content, tags: template.tags ?? [],
    };
    tally.add(await insertUnderPolicy<PromptTemplate>({
      kind: 'prompt template',
      label: template.name,
      incomingId: template.id,
      strategy: options.conflictStrategy,
      findExisting: () => promptTemplates.findUserCreatedByName(template.name),
      create: ({ duplicate }) => promptTemplates.create({
        ...templateData,
        // A bundle never brings a built-in; those come from code.
        isBuiltIn: false,
        ...(duplicate ? { name: `${template.name} (imported)` } : {}),
      }),
      overwrite: {
        update: (existing) => {
          // A file that says nothing of tags is one whose tags were taken out
          // because those here could not be read (`unread-tags.ts`): the
          // template keeps the tags it has, and takes the rest of the file.
          const { tags: _tags, ...withoutTags } = templateData;
          return promptTemplates.update(existing.id, template.tags === undefined ? withoutTags : templateData);
        },
      },
      warnings,
    }));
  }

  moduleLogger.debug('Prompt template import complete', {
    created: tally.created, updated: tally.updated, skipped: tally.skipped, failed: tally.failed,
  });
  return countsFrom(tally);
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
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import provider model', {
        modelId: model.modelId,
        error: getErrorMessage(error),
      });
      skipped++;
    }
  }

  moduleLogger.debug('Provider model import complete', { imported, skipped });
  return { imported, skipped };
}

/**
 * Whether a plugin provides tools to the models: its manifest declares
 * `TOOL_PROVIDER`. A plugin not installed here counts as one, since its
 * capabilities cannot be known.
 */
function providesTools(pluginName: string): boolean {
  const plugin = pluginRegistry.get(pluginName);
  if (!plugin) return true;
  return plugin.capabilities.includes('TOOL_PROVIDER');
}

/** What an import will do with one plugin's archived config. */
interface PluginConfigPlan {
  config: ExportedPluginConfig;
  incoming: Record<string, unknown>;
  /** Switch the plugin off (the archive's "off", or a tool plugin's settings change). */
  switchOff: boolean;
  /** Switched off because a tool plugin's settings change: warn the user to review them. */
  forReview: boolean;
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
 *
 * The on/off choice is written only through the enablement door
 * (`persistPluginEnablement`), and only to switch a plugin off:
 *
 * - an archive's "off" is applied; its "on" never is;
 * - when the merge changes the stored settings of a plugin that provides
 *   tools (or of one not installed here), that plugin is switched off and a
 *   warning names it, so the user reviews the settings and switches it on.
 *
 * In three passes, so a plugin never runs with imported settings it was to
 * be switched off for: first every config is planned (read, compared,
 * classified); then every switch-off is written and, when a plugin that is
 * on was switched off, the plugins are reloaded once, as the switch in
 * Settings does; only then are the settings written. A config whose
 * switch-off failed keeps its stored settings, is counted as skipped, and
 * gets a warning.
 */
export async function importPluginConfigs(
  configs: ExportedPluginConfig[],
  warnings: string[]
): Promise<ImportCounts> {
  const globalRepos = getRepositories();
  let imported = 0;
  let skipped = 0;

  moduleLogger.debug('Importing plugin configs', { count: configs.length });

  const failMessage = (pluginName: string, error: unknown) => {
    warnings.push(`Failed to import plugin config for "${pluginName}": ${publicErrorMessage(error)}`);
    moduleLogger.warn('Failed to import plugin config', { pluginName, error: getErrorMessage(error) });
    skipped++;
  };

  // 1. Plan: read each stored config and decide what happens to it.
  const plans: PluginConfigPlan[] = [];
  for (const config of configs) {
    try {
      const incoming = (config.config ?? {}) as Record<string, unknown>;
      const existing = await globalRepos.pluginConfigs.findByPlugin(config.pluginName);
      const before = (existing?.config ?? {}) as Record<string, unknown>;
      const settingsChanged = !isDeepStrictEqual({ ...before, ...incoming }, before);
      const toolPlugin = providesTools(config.pluginName);
      const forReview = settingsChanged && toolPlugin;
      const switchOff = forReview || config.enabled === false;
      moduleLogger.debug('Planned plugin config import', {
        pluginName: config.pluginName,
        settingsChanged,
        toolPlugin,
        archivedEnabled: config.enabled ?? null,
        switchOff,
      });
      plans.push({ config, incoming, switchOff, forReview });
    } catch (error) {
      failMessage(config.pluginName, error);
    }
  }

  // 2. Switch off, then reload once, before any settings are written.
  const toWrite: PluginConfigPlan[] = [];
  let reloadNeeded = false;
  for (const plan of plans) {
    if (!plan.switchOff) {
      toWrite.push(plan);
      continue;
    }
    const pluginName = plan.config.pluginName;
    try {
      await persistPluginEnablement(pluginName, false);
      if (pluginRegistry.get(pluginName)?.enabled) reloadNeeded = true;
      toWrite.push(plan);
    } catch (error) {
      warnings.push(
        `Plugin "${pluginName}" could not be switched off, so its settings were not imported: ${publicErrorMessage(error)}`
      );
      moduleLogger.warn('Could not switch an imported plugin off; its settings are not imported', {
        pluginName,
        error: getErrorMessage(error),
      });
      skipped++;
    }
  }

  if (reloadNeeded) {
    moduleLogger.debug('The import switched a plugin off; reloading the plugins before writing settings');
    try {
      const reload = await reloadPlugins();
      if (reload.kind === 'failed') {
        const detail = reload.errors.map((e) => e.error).join('; ');
        moduleLogger.warn('Could not reload the plugins after the import switched one off', {
          errors: reload.errors,
        });
        warnings.push(
          detail
            ? `Plugin on/off choices were saved, but the plugins could not be reloaded at once (${detail}); they take effect at the next reload or restart.`
            : 'Plugin on/off choices were saved, but the plugins could not be reloaded at once; they take effect at the next reload or restart.',
        );
      }
    } catch (error) {
      // The choice is saved; it takes effect at the next reload or restart.
      moduleLogger.warn('Could not reload the plugins after the import switched one off', {
        error: getErrorMessage(error),
      });
      warnings.push(
        `Plugin on/off choices were saved, but the plugins could not be reloaded at once (${publicErrorMessage(error)}); they take effect at the next reload or restart.`,
      );
    }
  }

  // 3. Write the settings.
  for (const { config, incoming, forReview } of toWrite) {
    try {
      await globalRepos.pluginConfigs.upsertForPlugin(config.pluginName, incoming);
      imported++;

      if (forReview) {
        warnings.push(
          `Plugin "${config.pluginName}" provides tools and its settings were imported, so it is switched off. ` +
            'Review its settings in Settings → Plugins, then switch it on.'
        );
      }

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
      failMessage(config.pluginName, error);
    }
  }

  moduleLogger.debug('Plugin config import complete', { imported, skipped, reloaded: reloadNeeded });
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
  settings: ExportedInstanceSetting[],
  warnings: string[]
): Promise<ImportCounts> {
  let imported = 0;
  let skipped = 0;
  const names = createInstanceSettingNameIndex();

  moduleLogger.debug('Importing instance settings', { count: settings.length });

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
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import instance setting', {
        key: setting.key,
        error: getErrorMessage(error),
      });
      skipped++;
    }
  }

  moduleLogger.debug('Instance setting import complete', { imported, skipped });
  return { imported, skipped };
}
