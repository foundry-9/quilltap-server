/**
 * Which module export the host reads for each manifest capability, and the
 * shape that export must have.
 *
 * The host's plugin loader and `quilltap plugins validate` both check a
 * contract-1 plugin's module with {@link checkExportShape}, so a plugin that
 * passes here is a plugin the host can load. An export the host never reads
 * (`scoringPlugin`, say) satisfies nothing.
 *
 * @module @quilltap/plugin-sdk/contract/capabilities
 */

import type { PluginCapability } from './manifest';

/**
 * The module export each capability is read from. `API_ROUTES` has none:
 * its routes are declared in the manifest's `apiRoutes`.
 */
export const CAPABILITY_EXPORTS: { readonly [Capability in PluginCapability]: 'plugin' | 'moderationPlugin' | null } = {
  LLM_PROVIDER: 'plugin',
  EMBEDDING_PROVIDER: 'plugin',
  IMAGE_PROVIDER: 'plugin',
  TOOL_PROVIDER: 'plugin',
  SEARCH_PROVIDER: 'plugin',
  MODERATION_PROVIDER: 'moderationPlugin',
  SYSTEM_PROMPT: 'plugin',
  API_ROUTES: null,
};

/** The answer of {@link checkExportShape}. */
export type ExportShapeCheck = { ok: true } | { ok: false; error: string };

/** What each capability requires of its export, besides being an object. */
const REQUIRED_MEMBERS: { readonly [Capability in PluginCapability]: readonly string[] } = {
  LLM_PROVIDER: ['metadata', 'config', 'validateApiKey', 'text'],
  EMBEDDING_PROVIDER: ['metadata', 'config', 'validateApiKey', 'embedding'],
  IMAGE_PROVIDER: ['metadata', 'config', 'validateApiKey', 'image'],
  TOOL_PROVIDER: ['metadata', 'getToolDefinitions', 'executeByName', 'validateInput', 'formatResults'],
  SEARCH_PROVIDER: ['metadata', 'config', 'executeSearch', 'formatResults'],
  MODERATION_PROVIDER: ['metadata', 'config', 'moderate'],
  SYSTEM_PROMPT: ['metadata', 'prompts'],
  API_ROUTES: [],
};

/** Members that must be functions (the rest must be present and not null). */
const FUNCTION_MEMBERS = new Set([
  'validateApiKey',
  'getToolDefinitions',
  'executeByName',
  'validateInput',
  'formatResults',
  'executeSearch',
  'moderate',
]);

/** Provider parts and what each must hold. */
const PROVIDER_PART_FUNCTIONS: Readonly<Record<string, readonly string[]>> = {
  text: ['createProvider', 'getAvailableModels'],
  image: ['createProvider'],
  embedding: ['createProvider'],
};

/**
 * A named export of a loaded plugin module: `module[name]`, or
 * `module.default[name]` for an ESM-transpiled bundle.
 */
export function readModuleExport(pluginModule: unknown, exportName: string): unknown {
  if (!pluginModule || (typeof pluginModule !== 'object' && typeof pluginModule !== 'function')) return undefined;
  const mod = pluginModule as Record<string, unknown>;
  const direct = mod[exportName];
  if (direct !== undefined) return direct;
  const fallback = mod.default;
  return fallback && typeof fallback === 'object' ? (fallback as Record<string, unknown>)[exportName] : undefined;
}

/**
 * Check that a plugin module provides what one of its declared capabilities
 * needs: the export {@link CAPABILITY_EXPORTS} names, with the members the
 * host calls. `API_ROUTES` has no export to check here (its handler files are
 * checked where the file system is).
 *
 * @param capability - A capability the manifest declares
 * @param pluginModule - The loaded module (its exports object)
 */
export function checkExportShape(capability: PluginCapability, pluginModule: unknown): ExportShapeCheck {
  const exportName = CAPABILITY_EXPORTS[capability];
  if (exportName === null) return { ok: true };

  const exported = readModuleExport(pluginModule, exportName);
  if (!exported || typeof exported !== 'object') {
    return { ok: false, error: `${capability} needs an exported \`${exportName}\` object; the module has none.` };
  }

  const record = exported as Record<string, unknown>;
  for (const member of REQUIRED_MEMBERS[capability]) {
    const value = record[member];
    if (FUNCTION_MEMBERS.has(member)) {
      if (typeof value !== 'function') {
        return { ok: false, error: `${capability}: \`${exportName}.${member}\` must be a function.` };
      }
    } else if (value === undefined || value === null) {
      return { ok: false, error: `${capability}: \`${exportName}.${member}\` is missing.` };
    }
  }

  for (const [part, functions] of Object.entries(PROVIDER_PART_FUNCTIONS)) {
    if (!REQUIRED_MEMBERS[capability].includes(part)) continue;
    const value = record[part];
    if (typeof value !== 'object') {
      return { ok: false, error: `${capability}: \`${exportName}.${part}\` must be an object.` };
    }
    for (const fn of functions) {
      if (typeof (value as Record<string, unknown>)[fn] !== 'function') {
        return { ok: false, error: `${capability}: \`${exportName}.${part}.${fn}\` must be a function.` };
      }
    }
  }

  if (capability === 'SYSTEM_PROMPT' && !Array.isArray(record.prompts)) {
    return { ok: false, error: 'SYSTEM_PROMPT: `plugin.prompts` must be an array.' };
  }

  return { ok: true };
}
