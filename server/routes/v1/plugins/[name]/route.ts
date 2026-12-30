/**
 * Plugins API v1 - Individual Plugin Endpoint
 *
 * GET /api/v1/plugins/[name] - Get plugin details
 * GET /api/v1/plugins/[name]?action=get-config - Get plugin configuration
 * PUT /api/v1/plugins/[name] - Enable/disable plugin
 * POST /api/v1/plugins/[name]?action=set-config - Update plugin configuration
 *
 * A stored secret never leaves by this route. Both config answers go through
 * `answerableConfig`: a secret or password field that holds a stored value is
 * answered as `STORED_SECRET_PLACEHOLDER`, and `set-config` reads that
 * placeholder back as "keep what is stored".
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import { pluginRegistry } from '@/lib/plugins/registry';
import { persistPluginEnablement } from '@/lib/plugins/enablement';
import { reloadPlugins } from '@/lib/plugins/loader';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { effectivePluginConfig } from '@/lib/plugins/effective-config';
import { isSecretConfigField, maskPluginConfigSecrets } from '@/lib/plugins/config-secrets';
import { isStoredSecretPlaceholder } from '@/lib/plugins/stored-secret';
import { SetEnabledSchema, setConfigSchema } from '@/lib/api/contract/schemas/plugins';
import { logger } from '@/lib/logger';
import { notFound, badRequest, categoryErrorResponse, serverError, validationError, successResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { API } from '@/lib/api/contract';
import { toError } from '@/lib/error-utils';


// ============================================================================
// The config this route answers
// ============================================================================

/** A tool plugin's own defaults (`getDefaultConfig()`), for every tool it owns. */
function toolPluginDefaults(name: string): Record<string, unknown> {
  let pluginDefaults: Record<string, unknown> = {};
  for (const key of toolRegistry.getToolKeysOwnedBy(name)) {
    try {
      pluginDefaults = { ...pluginDefaults, ...toolRegistry.getDefaultConfig(key) };
    } catch (error) {
      logger.warn('[Plugins v1] Tool plugin defaults unavailable for config request', {
        pluginName: name,
        toolKey: key,
        error: toError(error).message,
      });
    }
  }
  return pluginDefaults;
}

/**
 * A plugin's configuration as this route answers it: the manifest's defaults,
 * the tool plugin's own defaults, then the saved settings — the configuration
 * a tool call gets (#602) — with every stored secret replaced by the
 * placeholder. `get-config` and `set-config` both answer this, and nothing else.
 */
function answerableConfig(
  name: string,
  configSchema: unknown,
  saved: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const pluginDefaults = toolPluginDefaults(name);
  const effective = effectivePluginConfig(name, { pluginDefaults, saved });
  const defaults = effectivePluginConfig(name, { pluginDefaults });
  const { config, maskedKeys } = maskPluginConfigSecrets(configSchema, effective, defaults);
  logger.debug('[Plugins v1] Plugin config prepared for an answer', {
    pluginName: name,
    keyCount: Object.keys(config).length,
    maskedKeys,
  });
  return config;
}

// ============================================================================
// Action Handlers
// ============================================================================

async function handleGetConfig(req: Request, context: any, name: string) {
  const { user, repos } = context;

  try {

    if (!pluginRegistry.has(name)) {
      logger.warn('[Plugins v1] Plugin not found for config request', {
        pluginName: name,
        userId: user.id,
      });
      return notFound('Plugin');
    }

    const plugin = pluginRegistry.get(name);
    if (!plugin) {
      return notFound('Plugin');
    }

    // Get the config schema from the manifest
    const configSchema = plugin.manifest.configSchema || [];

    // Get user's current configuration
    const userConfig = await repos.pluginConfigs.findByPlugin(name);

    return Response.json({
      pluginName: name,
      pluginTitle: plugin.manifest.title,
      configSchema,
      config: answerableConfig(name, configSchema, userConfig?.config as Record<string, unknown> | undefined),
      hasUserConfig: !!userConfig,
    });
  } catch (error) {
    logger.error(
      '[Plugins v1] Error getting plugin config',
      { pluginName: name, userId: user.id },
      toError(error)
    );
    return serverError('Failed to get plugin configuration');
  }
}

async function handleSetConfig(req: Request, context: any, name: string) {
  const { user, repos } = context;

  if (!pluginRegistry.has(name)) {
    logger.warn('[Plugins v1] Plugin not found for config update', {
      pluginName: name,
      userId: user.id,
    });
    return notFound('Plugin');
  }

  const plugin = pluginRegistry.get(name);
  if (!plugin) {
    return notFound('Plugin');
  }

  // Parse request body
  const body = await req.json();
  const parseResult = setConfigSchema.safeParse(body);

  if (!parseResult.success) {
    return validationError(parseResult.error);
  }

  const { config } = parseResult.data;

  // Validate config against schema
  const configSchema = plugin.manifest.configSchema || [];
  const validatedConfig: Record<string, unknown> = {};
  const errors: string[] = [];
  const keptSecretKeys: string[] = [];

  for (const field of configSchema) {
    const value = config[field.key];

    // The placeholder a config answer gave for a stored secret, sent back
    // unchanged: what is stored stands. The key is left out of the write, and
    // `upsertForPlugin` merges over the stored config, so it is kept as it is
    // (no default is applied, and the placeholder itself is never stored).
    if (isSecretConfigField(field) && isStoredSecretPlaceholder(value)) {
      keptSecretKeys.push(field.key);
      continue;
    }

    // Apply default if not provided
    if (value === undefined || value === null) {
      if (field.default !== undefined) {
        validatedConfig[field.key] = field.default;
      }
      continue;
    }

    // Type validation based on field type
    switch (field.type) {
      case 'text':
      case 'textarea':
      case 'password':
      case 'url':
      case 'email':
        if (typeof value !== 'string') {
          errors.push(`${field.key}: expected string`);
        } else {
          validatedConfig[field.key] = value;
        }
        break;

      case 'number':
        if (typeof value !== 'number') {
          errors.push(`${field.key}: expected number`);
        } else {
          if (field.min !== undefined && value < field.min) {
            errors.push(`${field.key}: value must be at least ${field.min}`);
          } else if (field.max !== undefined && value > field.max) {
            errors.push(`${field.key}: value must be at most ${field.max}`);
          } else {
            validatedConfig[field.key] = value;
          }
        }
        break;

      case 'boolean':
        if (typeof value !== 'boolean') {
          errors.push(`${field.key}: expected boolean`);
        } else {
          validatedConfig[field.key] = value;
        }
        break;

      case 'select':
        if (field.options && Array.isArray(field.options)) {
          const validValues = field.options.map((o: any) =>
            typeof o === 'object' ? o.value : o
          );
          if (!validValues.includes(value)) {
            errors.push(`${field.key}: invalid option`);
          } else {
            validatedConfig[field.key] = value;
          }
        } else {
          validatedConfig[field.key] = value;
        }
        break;

      default:
        validatedConfig[field.key] = value;
    }
  }

  if (errors.length > 0) {
    // A category answer: the label in `error`, the field sentences in `message`.
    logger.debug('[Plugins v1] Plugin configuration refused', { pluginName: name, errors });
    return categoryErrorResponse('Validation failed', errors.join('; '), 400, { details: errors });
  }

  // Upsert the configuration
  const updatedConfig = await repos.pluginConfigs.upsertForPlugin(name, validatedConfig);

  logger.info('[Plugins v1] Plugin config updated', {
    pluginName: name,
    userId: user.id,
    fieldCount: Object.keys(validatedConfig).length,
    keptSecretKeys,
  });

  return Response.json({
    success: true,
    pluginName: name,
    config: answerableConfig(name, configSchema, updatedConfig.config as Record<string, unknown> | undefined),
  });
}

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextParamsHandler<{ name: string }>(
  async (req: Request, context, { name }) => {
    const { user } = context;

    try {
      return await dispatchAction(
        req,
        API['/api/v1/plugins/[name]'].GET,
        { 'get-config': () => handleGetConfig(req, context, name) },
        async () => {
          if (!pluginRegistry.has(name)) {
            logger.warn('[Plugins v1] Plugin not found', {
              pluginName: name,
              userId: user.id,
            });
            return notFound('Plugin');
          }

          const plugin = pluginRegistry.get(name);
          return successResponse({
            name: plugin?.manifest.name,
            title: plugin?.manifest.title,
            version: plugin?.manifest.version,
            description: plugin?.manifest.description,
            author: plugin?.manifest.author,
            enabled: plugin?.enabled,
            capabilities: plugin?.capabilities,
          });
        }
      );
    } catch (error) {
      logger.error(
        '[Plugins v1] Error fetching plugin',
        { pluginName: name, userId: user.id },
        toError(error)
      );
      return serverError('Failed to fetch plugin');
    }
  }
);

// ============================================================================
// POST Handler
// ============================================================================

export const POST = createContextParamsHandler<{ name: string }>(
  async (req: Request, context, { name }) =>
    dispatchAction(req, API['/api/v1/plugins/[name]'].POST, { 'set-config': () => handleSetConfig(req, context, name) })
);

// ============================================================================
// PUT Handler - Enable/Disable Plugin
// ============================================================================

export const PUT = createContextParamsHandler<{ name: string }>(
  async (req: Request, context, { name }) => {
    const { user } = context;

    // A malformed body is the middleware's 400.
    const { enabled } = SetEnabledSchema.parse(await req.json());

    try {

      // Try to find plugin by name first in registry
      let pluginName = name;
      let found = false;

      if (pluginRegistry.has(pluginName)) {
        found = true;
      } else {
        // Try to find by package name if direct name lookup fails
        const allPlugins = pluginRegistry.getAll();
        const registryPlugin = allPlugins.find(p => p.packageName === name);

        if (registryPlugin) {
          pluginName = registryPlugin.manifest.name;
          found = true;
        }
      }

      if (!found) {
        logger.warn('[Plugins v1] Plugin not found for toggle', { pluginName: name, userId: user.id });
        return notFound('Plugin');
      }

      // Save the choice first, so a restart keeps it; then reload the plugins,
      // which reads the saved choices, rebuilds every capability registry
      // (providers, tools, search, moderation, system prompts, API routes),
      // re-seeds the built-in prompts and tells the job child (#476).
      await persistPluginEnablement(pluginName, enabled);
      logger.debug('[Plugins v1] Plugin choice saved; reloading the plugins', { pluginName, enabled });
      const reload = await reloadPlugins();

      // The reload did not load the plugins (theme-only or failed): the choice
      // is saved and takes effect at the next full load.
      if (reload.kind !== 'loaded') {
        logger.warn('[Plugins v1] Plugin choice saved, but the plugins could not be reloaded; it takes effect at the next load', {
          pluginName,
          enabled,
          kind: reload.kind,
          reloadErrors: reload.errors.map((e) => e.error),
        });
        return Response.json(
          {
            success: true,
            pending: true,
            message: `Your choice is saved, but the plugins could not be reloaded just now. The plugin will be ${enabled ? 'switched on' : 'switched off'} at the next load.`,
            name: pluginName,
            enabled,
          },
          { status: 202 },
        );
      }

      logger.info('[Plugins v1] Plugin toggled', {
        pluginName,
        enabled,
        userId: user.id,
        liveEnabled: pluginRegistry.get(pluginName)?.enabled,
        reloadErrors: reload.errors.length,
      });

      return Response.json({
        success: true,
        message: `Plugin ${enabled ? 'enabled' : 'disabled'} successfully`,
        name: pluginName,
        enabled,
      });
    } catch (error) {
      logger.error(
        '[Plugins v1] Error toggling plugin',
        { pluginName: name, userId: user.id },
        toError(error)
      );
      return serverError('Failed to toggle plugin');
    }
  }
);
