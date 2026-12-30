/**
 * Tool Registry
 *
 * Singleton registry for managing LLM tool plugins.
 * Provides centralized access to tool plugins, metadata, and execution methods.
 *
 * All tool plugins use the multi-tool pattern - they provide an array of tools
 * via getToolDefinitions() and execute tools via executeByName().
 *
 * @module plugins/tool-registry
 */

import type {
  ToolPlugin,
  ToolMetadata,
  UniversalTool,
  ToolExecutionContext,
  ToolExecutionResult,
} from '@quilltap/plugin-sdk';
import { getErrorMessage } from '@/lib/error-utils';
import { withTimeout } from '@/lib/promise-timeout';
import { toolEffectSpecFromDeclaration, type ToolEffectSpec } from '@/lib/tools/effect-types';
import { isReservedToolName } from '@/lib/constants/reserved-tool-names';
import { AbstractMapRegistry } from './abstract-map-registry';
import { effectivePluginConfig } from './effective-config';
import type { BaseRegistryState } from './base-registry';

// ============================================================================
// CONSTANTS & TIMEOUT / STOP HELPERS
// ============================================================================

/** Maximum time Quilltap waits for a plugin tool's `executeByName` to answer (5 minutes). */
export const PLUGIN_TOOL_TIMEOUT_MS = 300_000;

/** Private marker error distinguishing a plugin tool timeout from a plugin's own error. */
class PluginToolTimeoutError extends Error {
  constructor() {
    super('Plugin tool timed out');
    this.name = 'PluginToolTimeoutError';
  }
}

type RaceWithStopResult<T> =
  | { stopped: false; value: T }
  | { stopped: true };

/**
 * Wait for `promise` to settle, or settle with `{ stopped: true }` as soon as
 * `stopSignal` aborts. Treats an already-aborted signal as a stop at once,
 * removes its abort listener as soon as the race ends, and prevents an
 * unhandled rejection if the abandoned promise rejects later.
 */
async function raceWithStop<T>(
  promise: Promise<T>,
  stopSignal?: AbortSignal
): Promise<RaceWithStopResult<T>> {
  if (!stopSignal) {
    return { stopped: false, value: await promise };
  }
  if (stopSignal.aborted) {
    promise.catch(() => {});
    return { stopped: true };
  }

  let onAbort!: () => void;
  const stopped = new Promise<RaceWithStopResult<T>>((resolve) => {
    onAbort = () => resolve({ stopped: true });
    stopSignal.addEventListener('abort', onAbort, { once: true });
  });

  // Prevent an unhandled rejection if `stopped` wins and `promise` rejects later.
  promise.catch(() => {});

  try {
    return await Promise.race([
      promise.then((value): RaceWithStopResult<T> => ({ stopped: false, value })),
      stopped,
    ]);
  } finally {
    stopSignal.removeEventListener('abort', onAbort);
  }
}

function toolNotRunError(toolName: string): string {
  return `The tool '${toolName}' was not run, because it was stopped before it began.`;
}

function toolTimedOutError(toolName: string): string {
  return `The tool '${toolName}' did not answer within 5 minutes, so Quilltap stopped waiting for it. It may still have done its work, so check before running it again.`;
}

function toolStoppedError(toolName: string): string {
  return `The tool '${toolName}' was stopped before it answered. It may still have done its work, so check before running it again.`;
}

// ============================================================================
// TYPES
// ============================================================================

export interface ToolRegistryState extends BaseRegistryState {
  /** All registered tool plugins */
  plugins: Map<string, ToolPlugin>;
  errors: Map<string, string>;
  /**
   * The plugin that owns each registered tool plugin, by registry key
   * (`metadata.toolName`): its manifest name, the name its saved
   * configuration is stored under. Filled by the loader.
   */
  owners: Map<string, string>;
}

// ============================================================================
// GLOBAL STATE PERSISTENCE
// ============================================================================

// Extend globalThis type for our tool registry state
// This ensures state persists across dev-server module reloads
declare global {
  var __quilltapToolRegistryState: ToolRegistryState | undefined;
}

// ============================================================================
// REGISTRY SINGLETON
// ============================================================================

class ToolRegistry extends AbstractMapRegistry<ToolPlugin, ToolRegistryState> {
  protected readonly registryName = 'tool-registry';
  protected readonly globalStateKey = '__quilltapToolRegistryState';

  protected createEmptyState(): ToolRegistryState {
    return {
      initialized: false,
      plugins: new Map(),
      errors: new Map(),
      owners: new Map(),
      lastInitTime: null,
    };
  }

  protected getItemMap(): Map<string, ToolPlugin> {
    return this.state.plugins;
  }

  protected getErrorMap(): Map<string, string> {
    return this.state.errors;
  }

  /**
   * Register a tool plugin
   *
   * @param plugin The tool plugin to register
   * @throws Error if plugin with same name is already registered
   */
  registerPlugin(plugin: ToolPlugin): void {
    const pluginName = plugin.metadata.toolName;

    if (this.state.plugins.has(pluginName)) {
      const error = `Plugin '${pluginName}' is already registered`;
      this.registryLogger.warn(error);
      throw new Error(error);
    }

    // Every tool plugin provides its tools through getToolDefinitions and
    // runs them through executeByName.
    if (typeof plugin.getToolDefinitions !== 'function' || typeof plugin.executeByName !== 'function') {
      const error = `Plugin '${pluginName}' must implement getToolDefinitions and executeByName`;
      this.registryLogger.error(error);
      throw new Error(error);
    }

    this.state.plugins.set(pluginName, plugin);
  }

  /**
   * Get a specific plugin by name
   *
   * @param name The plugin name
   * @returns The plugin or null if not found
   */
  getPlugin(name: string): ToolPlugin | null {
    return this.state.plugins.get(name) || null;
  }

  /**
   * Get all registered plugins
   *
   * @returns Array of all registered plugins
   */
  getAllPlugins(): ToolPlugin[] {
    return Array.from(this.state.plugins.values());
  }

  /**
   * Check if a plugin is registered
   *
   * @param name The plugin name
   * @returns true if plugin is registered
   */
  hasPlugin(name: string): boolean {
    return this.state.plugins.has(name);
  }

  /**
   * Get list of all registered plugin names
   *
   * @returns Array of plugin names
   */
  getPluginNames(): string[] {
    return Array.from(this.state.plugins.keys());
  }

  /**
   * The manifest name of the plugin that registered a tool plugin, which is
   * the name its saved configuration is stored under (`plugin_configs`), or
   * null when the registry was filled without one. Never rebuild it from a
   * tool name: `qtap-plugin-word-count` registers `word_count` (#578).
   *
   * @param name The registry key (`metadata.toolName`)
   */
  getOwningPluginName(name: string): string | null {
    // `?.`: a state object made by an older copy of this module (a dev
    // server's hot reload keeps it on globalThis) has no owners map.
    return this.state.owners?.get(name) ?? null;
  }

  /**
   * The configuration a tool plugin is called with: the defaults its
   * manifest's `configSchema` declares, overlaid by its own defaults
   * (`getDefaultConfig`), overlaid by its own saved settings from `configs`
   * (`effectivePluginConfig`, the same answer the settings form's
   * `get-config` shows; #602). Never another plugin's: saved settings can
   * hold tokens and addresses. Every registry path that calls into a plugin
   * with a configuration resolves it here.
   *
   * @param name The registry key (`metadata.toolName`)
   * @param configs Registry key → saved settings, as `loadSavedToolConfigs`
   *   (`lib/plugins/tool-configs.ts`) returns it
   */
  configFor(name: string, configs: ReadonlyMap<string, Record<string, unknown>>): Record<string, unknown> {
    let pluginDefaults: Record<string, unknown> = {};
    try {
      pluginDefaults = this.getDefaultConfig(name);
    } catch (error) {
      this.registryLogger.warn('Tool plugin defaults unavailable; it is called without them', {
        plugin: name,
        error: getErrorMessage(error),
      });
    }
    return effectivePluginConfig(this.getOwningPluginName(name), {
      pluginDefaults,
      saved: configs.get(name),
    });
  }

  /**
   * The registry keys of the tool plugins a plugin (by manifest name) owns;
   * the inverse of {@link getOwningPluginName}.
   */
  getToolKeysOwnedBy(pluginName: string): string[] {
    const keys: string[] = [];
    for (const [key, owner] of this.state.owners ?? new Map<string, string>()) {
      if (owner === pluginName) keys.push(key);
    }
    return keys;
  }

  /**
   * Every plugin tool's declared effect, keyed by tool name: a plain effect, or
   * one computed from the call's input when the plugin declares a
   * `ToolCallEffect`. A plugin that declares nothing (or whose declaration
   * fails or is malformed) contributes nothing, so its tools count as `write`
   * wherever this map is consulted.
   *
   * @param configs Registry key (`metadata.toolName`) → saved settings, as
   *   `loadSavedToolConfigs` (`lib/plugins/tool-configs.ts`) returns it; each
   *   plugin gets only its own (see {@link configFor})
   */
  async getToolEffects(configs: ReadonlyMap<string, Record<string, unknown>>): Promise<Map<string, ToolEffectSpec>> {
    const effects = new Map<string, ToolEffectSpec>();
    for (const plugin of this.getAllPlugins()) {
      if (typeof plugin.getToolEffects !== 'function') continue;
      const pluginName = plugin.metadata.toolName;
      try {
        const declared = await plugin.getToolEffects(this.configFor(pluginName, configs));
        for (const [toolName, entry] of Object.entries(declared ?? {})) {
          const spec = toolEffectSpecFromDeclaration(entry);
          if (spec !== undefined) {
            effects.set(toolName, spec);
          } else {
            this.registryLogger.debug('Plugin declared an unreadable tool effect; the tool counts as write', {
              plugin: pluginName,
              tool: toolName,
            });
          }
        }
      } catch (error) {
        this.registryLogger.warn('Plugin tool effects unavailable; its tools count as write', {
          plugin: pluginName,
          error: getErrorMessage(error),
        });
      }
    }
    return effects;
  }

  /**
   * Get metadata for a specific plugin
   *
   * @param name The plugin name
   * @returns The plugin metadata or null if not found
   */
  getPluginMetadata(name: string): ToolMetadata | null {
    const plugin = this.getPlugin(name);
    return plugin?.metadata || null;
  }

  /**
   * Get metadata for all registered plugins
   *
   * @returns Array of plugin metadata objects
   */
  getAllPluginMetadata(): ToolMetadata[] {
    return this.getAllPlugins().map(p => p.metadata);
  }

  /**
   * Gather a plugin's tool definitions: the one place the host reads them.
   *
   * A tool whose name is reserved for one of Quilltap's own tools
   * (`lib/constants/reserved-tool-names.ts`) is dropped here and recorded as
   * the plugin's registry error, which its card in Settings shows. The other
   * tools of the same plugin are kept.
   *
   * @param plugin The plugin
   * @param config User configuration
   * @returns Promise resolving to the plugin's usable tool definitions
   */
  async gatherToolDefinitions(
    plugin: ToolPlugin,
    config: Record<string, unknown>
  ): Promise<UniversalTool[]> {
    const pluginName = plugin.metadata.toolName;
    const definitions = await plugin.getToolDefinitions(config);
    const kept: UniversalTool[] = [];
    const refused: string[] = [];
    for (const definition of definitions) {
      const toolName = definition?.function?.name;
      if (typeof toolName === 'string' && isReservedToolName(toolName)) {
        refused.push(toolName);
        continue;
      }
      kept.push(definition);
    }

    if (refused.length > 0) {
      this.registryLogger.debug('Dropped plugin tools whose names are reserved for built-in tools', {
        plugin: pluginName,
        tools: refused,
      });
      const error = reservedNameError(refused);
      if (this.state.errors.get(pluginName) !== error) {
        this.state.errors.set(pluginName, error);
        this.registryLogger.warn('Plugin offers tools named after built-in tools; they are refused', {
          plugin: pluginName,
          tools: refused,
        });
      }
    }

    return kept;
  }

  /**
   * The registry error recorded for a registered tool plugin (a refused
   * reserved name), or null. Keyed by the plugin object, so the loader can
   * put it on the right card.
   */
  getErrorForPlugin(plugin: object): string | null {
    const pluginName = (plugin as Partial<ToolPlugin>).metadata?.toolName;
    if (typeof pluginName !== 'string' || this.state.plugins.get(pluginName) !== plugin) return null;
    return this.state.errors.get(pluginName) ?? null;
  }

  /**
   * Get tool definitions for tools that are properly configured
   *
   * Filters out tools that require configuration but haven't been configured.
   *
   * @param toolConfigs Registry key → saved settings; each plugin gets only its own
   * @returns Promise resolving to array of tool definitions for configured tools
   */
  async getConfiguredToolDefinitions(
    toolConfigs: ReadonlyMap<string, Record<string, unknown>>
  ): Promise<UniversalTool[]> {
    const tools: UniversalTool[] = [];

    for (const [pluginName, plugin] of this.state.plugins) {
      const config = this.configFor(pluginName, toolConfigs);

      // Check if plugin is configured (if it requires configuration)
      if (plugin.isConfigured && !plugin.isConfigured(config)) {
        continue;
      }

      try {
        const pluginTools = await this.gatherToolDefinitions(plugin, config);

        tools.push(...pluginTools);
      } catch (error) {
        this.registryLogger.error('Error getting tools from plugin', {
          pluginName,
          error: getErrorMessage(error),
        });
      }
    }

    return tools;
  }

  /**
   * Find which plugin owns a tool by checking tool definitions
   *
   * @param toolName The tool name to find
   * @param toolConfigs Registry key → saved settings; each plugin is asked with only its own
   * @returns The plugin and its config, or null if not found
   */
  private async findPluginForTool(
    toolName: string,
    toolConfigs: ReadonlyMap<string, Record<string, unknown>>
  ): Promise<{ plugin: ToolPlugin; config: Record<string, unknown> } | null> {
    for (const [pluginName, plugin] of this.state.plugins) {
      const config = this.configFor(pluginName, toolConfigs);

      // Skip if plugin is not configured
      if (plugin.isConfigured && !plugin.isConfigured(config)) {
        continue;
      }

      try {
        const pluginTools = await this.gatherToolDefinitions(plugin, config);
        const ownsTool = pluginTools.some(t => t.function.name === toolName);

        if (ownsTool) {
          return { plugin, config };
        }
      } catch (error) {
        this.registryLogger.warn('Error checking plugin for tool', {
          toolName,
          pluginName,
          error: getErrorMessage(error),
        });
      }
    }

    return null;
  }

  /**
   * Execute a tool with the given input and context
   *
   * This is the main entry point for tool execution from the tool-executor.
   *
   * @param toolName The name of the tool to execute
   * @param input The input arguments from the LLM
   * @param context Execution context with user/chat info; the plugin's own
   *   configuration is added as `toolConfig`
   * @param toolConfigs Registry key → saved settings, as `loadSavedToolConfigs`
   *   returns it. Each plugin consulted (the owner search included) gets only
   *   its own settings, or its own defaults; omitted, every plugin gets its
   *   defaults
   * @param options Optional execution controls: `stopSignal` ends waiting for
   *   both the owner search and the plugin call when aborted (e.g. operator
   *   Stop or instance lock)
   * @returns Promise resolving to the execution result
   */
  async executeTool(
    toolName: string,
    input: Record<string, unknown>,
    context: Omit<ToolExecutionContext, 'toolConfig'>,
    toolConfigs: ReadonlyMap<string, Record<string, unknown>> = new Map(),
    options: { stopSignal?: AbortSignal } = {}
  ): Promise<ToolExecutionResult> {
    const { stopSignal } = options;

    // Already stopped on entry: do not search or call any plugin.
    if (stopSignal?.aborted) {
      this.registryLogger.info('Plugin tool not run: stopped before it began', {
        toolName,
      });
      return {
        success: false,
        error: toolNotRunError(toolName),
      };
    }

    // Find which plugin owns this tool; stop ends the wait, with no time limit.
    const search = await raceWithStop(this.findPluginForTool(toolName, toolConfigs), stopSignal);
    if (search.stopped) {
      this.registryLogger.info('Plugin tool not run: stopped during owner search', {
        toolName,
      });
      return {
        success: false,
        error: toolNotRunError(toolName),
      };
    }
    const found = search.value;

    if (!found) {
      const error = `Tool '${toolName}' not found in any registered plugin`;
      this.registryLogger.error(error);
      return {
        success: false,
        error,
      };
    }

    const { plugin, config } = found;
    const pluginName = plugin.metadata.toolName;
    this.registryLogger.debug('Tool plugin found for the call', {
      toolName,
      plugin: pluginName,
      savedSettings: toolConfigs.has(pluginName),
    });

    // Validate input; the tool's name tells a multi-tool plugin which schema applies
    if (!plugin.validateInput(input, toolName)) {
      const error = `Invalid input for tool '${toolName}'`;
      this.registryLogger.warn(error, { toolName, input });
      return {
        success: false,
        error,
      };
    }

    // Check again directly before calling the plugin: a Stop may have fired as
    // the owner search or validation finished.
    if (stopSignal?.aborted) {
      this.registryLogger.info('Plugin tool not run: stopped before it began', {
        toolName,
        pluginName,
      });
      return {
        success: false,
        error: toolNotRunError(toolName),
      };
    }

    const startedAt = Date.now();
    let abandoned = false;

    try {
      // Execute with the plugin's own configuration, as the one flat object it receives
      const pluginContext = {
        ...context,
        toolConfig: config,
      } satisfies ToolExecutionContext;
      const callPromise = Promise.resolve(plugin.executeByName(toolName, input, pluginContext));

      // Log and drop any settlement that arrives after Quilltap stopped waiting,
      // and ensure a late rejection never becomes an unhandled rejection.
      callPromise.then(
        (lateResult) => {
          if (!abandoned) return;
          this.registryLogger.info('Plugin tool settled after Quilltap stopped waiting for it', {
            toolName,
            pluginName,
            elapsedMs: Date.now() - startedAt,
            success: lateResult?.success,
          });
        },
        (lateError) => {
          if (!abandoned) return;
          this.registryLogger.info('Plugin tool rejected after Quilltap stopped waiting for it', {
            toolName,
            pluginName,
            elapsedMs: Date.now() - startedAt,
            error: getErrorMessage(lateError),
          });
        }
      );

      const outcome = await raceWithStop(
        withTimeout(
          callPromise,
          PLUGIN_TOOL_TIMEOUT_MS,
          () => new PluginToolTimeoutError(),
          stopSignal
        ),
        stopSignal
      );

      if (outcome.stopped) {
        abandoned = true;
        this.registryLogger.info('Plugin tool stopped before it answered', {
          toolName,
          pluginName,
        });
        return {
          success: false,
          error: toolStoppedError(toolName),
        };
      }

      return outcome.value;
    } catch (error) {
      if (error instanceof PluginToolTimeoutError) {
        abandoned = true;
        this.registryLogger.warn('Plugin tool timed out', {
          toolName,
          pluginName,
          timeoutMs: PLUGIN_TOOL_TIMEOUT_MS,
        });
        return {
          success: false,
          error: toolTimedOutError(toolName),
        };
      }

      const errorMessage = getErrorMessage(error);
      this.registryLogger.error('Tool execution failed', {
        toolName,
        pluginName,
        error: errorMessage,
      });
      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Format tool results for LLM consumption
   *
   * @param toolName The name of the tool
   * @param result The execution result to format
   * @param toolConfigs Registry key → saved settings; each plugin is asked with
   *   only its own (defaults when absent)
   * @returns Formatted string for LLM consumption
   */
  async formatToolResults(
    toolName: string,
    result: ToolExecutionResult,
    toolConfigs?: ReadonlyMap<string, Record<string, unknown>>
  ): Promise<string> {
    // Try to find the plugin that owns this tool
    const configs = toolConfigs || new Map<string, Record<string, unknown>>();
    const found = await this.findPluginForTool(toolName, configs);

    if (found?.plugin.formatResults) {
      return found.plugin.formatResults(result);
    }

    // Fallback: if result has formattedText, use it directly
    if (result.formattedText) {
      return result.formattedText;
    }

    // Last resort: stringify the result
    return JSON.stringify(result);
  }

  /**
   * Get default configuration for a plugin
   *
   * @param pluginName The plugin name
   * @returns Default configuration or empty object
   */
  getDefaultConfig(pluginName: string): Record<string, unknown> {
    const plugin = this.getPlugin(pluginName);
    return plugin?.getDefaultConfig?.() || {};
  }

  /**
   * Initialize the registry (called by the plugin system)
   *
   * @param plugins Array of tool plugins to register
   * @param owners Each plugin's manifest name, keyed by the plugin object (the
   *   loader's map); a plugin missing from it has no saved configuration
   */
  async initialize(plugins: ToolPlugin[], owners?: ReadonlyMap<object, string>): Promise<void> {
    // Clear existing state
    this.state.plugins.clear();
    this.state.errors.clear();
    this.state.owners = new Map();

    // Register all plugins
    for (const plugin of plugins) {
      try {
        this.registerPlugin(plugin);
        const owner = owners?.get(plugin);
        if (owner) {
          this.state.owners.set(plugin.metadata.toolName, owner);
        } else {
          this.registryLogger.debug('Tool plugin registered without an owning plugin name; its saved configuration cannot be found', {
            plugin: plugin.metadata.toolName,
          });
        }
      } catch (error) {
        let pluginName = owners?.get(plugin) ?? 'unknown';
        try {
          pluginName = plugin.metadata.toolName;
        } catch {
          // plugin.metadata itself threw; keep owner or 'unknown' so other tools still register
        }
        const errorMessage = getErrorMessage(error);
        this.state.errors.set(pluginName, errorMessage);
        this.registryLogger.warn('Failed to register plugin', {
          name: pluginName,
          error: errorMessage,
        });
      }
    }

    this.state.initialized = true;
    this.state.lastInitTime = new Date();
  }

  /**
   * Get registry statistics
   *
   * Overrides base class to use `plugins` key instead of `items`.
   *
   * @returns Statistics about registered plugins
   */
  getStats() {
    const keys = Array.from(this.getItemMap().keys());
    return {
      total: this.getItemMap().size,
      errors: this.getErrorMap().size,
      initialized: this.state.initialized,
      lastInitTime: this.state.lastInitTime?.toISOString() || null,
      items: keys,
      plugins: keys,
    };
  }

  /**
   * Get all errors from plugin registration
   *
   * Overrides base class to use `plugin` key instead of `name`.
   *
   * @returns Array of registration errors
   */
  getErrors(): Array<{ name: string; plugin: string; error: string }> {
    return Array.from(this.getErrorMap().entries()).map(([plugin, error]) => ({
      name: plugin,
      plugin,
      error,
    }));
  }

  /**
   * Export registry state for debugging/admin UI
   *
   * @returns Complete registry state
   */
  exportState() {
    return {
      initialized: this.state.initialized,
      lastInitTime: this.state.lastInitTime?.toISOString() || null,
      plugins: Array.from(this.state.plugins.entries()).map(([name, plugin]) => ({
        name,
        displayName: plugin.metadata.displayName,
        description: plugin.metadata.description,
        category: plugin.metadata.category,
        hasIcon: !!plugin.icon,
        requiresConfiguration: !!plugin.isConfigured,
      })),
      errors: Array.from(this.state.errors.entries()).map(([plugin, error]) => ({
        plugin,
        error,
      })),
      stats: this.getStats(),
    };
  }

}

/** The error a plugin's card shows when tools of it were refused for a reserved name. */
function reservedNameError(toolNames: string[]): string {
  const quoted = toolNames.map((name) => `'${name}'`).join(', ');
  return toolNames.length === 1
    ? `Tool ${quoted} was refused: the name belongs to a built-in Quilltap tool`
    : `Tools ${quoted} were refused: the names belong to built-in Quilltap tools`;
}

// ============================================================================
// SINGLETON INSTANCE
// ============================================================================

/**
 * Global tool registry instance
 */
export const toolRegistry = new ToolRegistry();

// ============================================================================
// CONVENIENCE FUNCTIONS
// ============================================================================

/**
 * Register a tool plugin
 *
 * @param plugin The tool plugin to register
 */
export function registerPlugin(plugin: ToolPlugin): void {
  toolRegistry.registerPlugin(plugin);
}

/**
 * Get a tool plugin by name
 *
 * @param name The plugin name
 * @returns The plugin or null
 */
export function getPlugin(name: string): ToolPlugin | null {
  return toolRegistry.getPlugin(name);
}

/**
 * Get all registered tool plugins
 *
 * @returns Array of all registered plugins
 */
export function getAllPlugins(): ToolPlugin[] {
  return toolRegistry.getAllPlugins();
}

/**
 * Check if a plugin is registered
 *
 * @param name The plugin name
 * @returns true if plugin exists
 */
export function hasPlugin(name: string): boolean {
  return toolRegistry.hasPlugin(name);
}

/**
 * Get list of plugin names
 *
 * @returns Array of plugin names
 */
export function getPluginNames(): string[] {
  return toolRegistry.getPluginNames();
}

/**
 * Get plugin metadata
 *
 * @param name The plugin name
 * @returns Plugin metadata or null
 */
export function getPluginMetadata(name: string): ToolMetadata | null {
  return toolRegistry.getPluginMetadata(name);
}

/**
 * Get all plugin metadata
 *
 * @returns Array of metadata for all plugins
 */
export function getAllPluginMetadata(): ToolMetadata[] {
  return toolRegistry.getAllPluginMetadata();
}

/**
 * Get tool definitions for configured plugins only
 *
 * @param toolConfigs Map of plugin name to user configuration
 * @returns Promise resolving to array of tool definitions
 */
export async function getConfiguredToolDefinitions(
  toolConfigs: ReadonlyMap<string, Record<string, unknown>>
): Promise<UniversalTool[]> {
  return toolRegistry.getConfiguredToolDefinitions(toolConfigs);
}

/**
 * Execute a tool
 *
 * @param toolName The tool name
 * @param input The input arguments
 * @param context Execution context (the plugin's own configuration is added)
 * @param toolConfigs Registry key → saved settings
 * @param options Optional execution controls (`stopSignal` ends waiting on Stop/lock)
 * @returns Execution result
 */
export async function executeTool(
  toolName: string,
  input: Record<string, unknown>,
  context: Omit<ToolExecutionContext, 'toolConfig'>,
  toolConfigs: ReadonlyMap<string, Record<string, unknown>> = new Map(),
  options: { stopSignal?: AbortSignal } = {}
): Promise<ToolExecutionResult> {
  return toolRegistry.executeTool(toolName, input, context, toolConfigs, options);
}

/**
 * Format tool results for LLM
 *
 * @param toolName The tool name
 * @param result The execution result
 * @returns Formatted string
 */
export async function formatToolResults(
  toolName: string,
  result: ToolExecutionResult
): Promise<string> {
  return toolRegistry.formatToolResults(toolName, result);
}

/**
 * Get default configuration for a plugin
 *
 * @param pluginName The plugin name
 * @returns Default configuration
 */
export function getDefaultToolConfig(pluginName: string): Record<string, unknown> {
  return toolRegistry.getDefaultConfig(pluginName);
}

/**
 * Initialize the tool registry
 *
 * @param plugins Array of tool plugins to register
 * @param owners Each plugin's manifest name, keyed by the plugin object
 */
export async function initializeToolRegistry(
  plugins: ToolPlugin[],
  owners?: ReadonlyMap<object, string>
): Promise<void> {
  return toolRegistry.initialize(plugins, owners);
}

/**
 * Get registry statistics
 *
 * @returns Statistics about registered plugins
 */
export function getToolRegistryStats() {
  return toolRegistry.getStats();
}

/**
 * Get registry errors
 *
 * @returns Array of registration errors
 */
export function getToolRegistryErrors() {
  return toolRegistry.getErrors();
}

/**
 * Check if registry is initialized
 *
 * @returns true if initialized
 */
export function isToolRegistryInitialized(): boolean {
  return toolRegistry.isInitialized();
}
