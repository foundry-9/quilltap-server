/**
 * Which keys of a plugin's stored config are secrets, and the two doors a
 * config leaves by: the redactor that removes them before a config leaves the
 * instance (a `.qtap` export or a backup), and the mask that stands in for
 * them when the API answers a config (`maskPluginConfigSecrets`).
 *
 * A config field is secret when its manifest declares `type: 'password'` or
 * `secret: true`. `secret` is read loosely from the field object, so a
 * manifest that predates the schema field still counts. When the plugin's
 * manifest cannot be resolved, nothing is known about its keys, so the whole
 * config is withheld (`redactedKeys: ['*']`).
 *
 * @module plugins/config-secrets
 */

import { isDeepStrictEqual } from 'node:util';

import { logger } from '@/lib/logger';
import { getPlugin } from '@/lib/plugins/registry';
import { STORED_SECRET_PLACEHOLDER } from '@/lib/plugins/stored-secret';

const secretsLogger = logger.child({ module: 'plugins:config-secrets' });

/** True when a config-schema field holds a secret. */
export function isSecretConfigField(field: unknown): boolean {
  if (!field || typeof field !== 'object') return false;
  const f = field as { type?: unknown; secret?: unknown };
  return f.type === 'password' || f.secret === true;
}

/** The secret keys a config schema declares. */
export function secretKeysOfConfigSchema(configSchema: unknown): Set<string> {
  if (!Array.isArray(configSchema)) return new Set();
  return new Set(
    configSchema
      .filter(isSecretConfigField)
      .map((field) => (field as { key?: unknown }).key)
      .filter((key): key is string => typeof key === 'string')
  );
}

/**
 * The secret keys of an installed plugin's config, or `null` when the plugin's
 * manifest is not available on this instance.
 */
export function resolveSecretConfigKeys(pluginName: string): Set<string> | null {
  const plugin = getPlugin(pluginName);
  if (!plugin) return null;
  return secretKeysOfConfigSchema(plugin.manifest.configSchema ?? []);
}

/**
 * Remove a plugin config's secret keys. `redactedKeys` names what was removed
 * (`['*']` when the whole config was withheld).
 */
export function redactPluginConfigSecrets(
  pluginName: string,
  config: Record<string, unknown>
): { config: Record<string, unknown>; redactedKeys: string[] } {
  const secretKeys = resolveSecretConfigKeys(pluginName);
  if (secretKeys === null) {
    secretsLogger.warn('Plugin manifest unavailable — withholding entire config', { pluginName });
    return { config: {}, redactedKeys: ['*'] };
  }
  const entries = Object.entries(config ?? {});
  const redactedKeys = entries.filter(([key]) => secretKeys.has(key)).map(([key]) => key);
  secretsLogger.debug('Redacted plugin config secrets', { pluginName, redactedKeys });
  return {
    config: Object.fromEntries(entries.filter(([key]) => !secretKeys.has(key))),
    redactedKeys,
  };
}

/** Nothing is stored in a blank value, so there is nothing in it to hide. */
function isBlankConfigValue(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** Every key a config schema declares, secret or not. */
function declaredKeysOfConfigSchema(configSchema: unknown): Set<string> {
  if (!Array.isArray(configSchema)) return new Set();
  return new Set(
    configSchema
      .map((field) => (field as { key?: unknown } | null)?.key)
      .filter((key): key is string => typeof key === 'string')
  );
}

/**
 * A plugin config as the API may answer it: every secret key that holds a
 * value of the operator's is answered as `STORED_SECRET_PLACEHOLDER`. So is a
 * key the schema does not declare at all: nothing is known about it (it may be
 * a secret field an earlier version of the plugin declared), so it is treated
 * as one. A blank value is answered as it is, and so is one equal to the
 * plugin's own default (`defaults`: the config with nothing saved), which the
 * manifest or the plugin's code already publishes. `maskedKeys` names what
 * was replaced.
 *
 * `set-config` reads the placeholder back as "keep what is stored".
 */
export function maskPluginConfigSecrets(
  configSchema: unknown,
  config: Record<string, unknown>,
  defaults: Record<string, unknown> = {}
): { config: Record<string, unknown>; maskedKeys: string[] } {
  const secretKeys = secretKeysOfConfigSchema(configSchema);
  const declaredKeys = declaredKeysOfConfigSchema(configSchema);
  const maskedKeys: string[] = [];
  const masked = Object.fromEntries(
    Object.entries(config ?? {}).map(([key, value]) => {
      const mayBeShown = declaredKeys.has(key) && !secretKeys.has(key);
      if (mayBeShown || isBlankConfigValue(value) || isDeepStrictEqual(value, defaults[key])) {
        return [key, value];
      }
      maskedKeys.push(key);
      return [key, STORED_SECRET_PLACEHOLDER];
    })
  );
  secretsLogger.debug('Masked plugin config secrets for an API answer', { maskedKeys });
  return { config: masked, maskedKeys };
}
