/**
 * MCP Server Connector Plugin
 *
 * Connects to MCP (Model Context Protocol) servers via SSE and dynamically
 * exposes their tools to LLMs. Supports multiple server connections with
 * various authentication methods.
 *
 * @module qtap-plugin-mcp
 */

import type {
  ToolPlugin,
  ToolMetadata,
  ToolHierarchyInfo,
  ToolEffect,
  ToolExecutionContext,
  ToolExecutionResult,
  UniversalTool,
} from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';
import { connectionManager } from './connection-manager';
import { parseServerConfigs } from './security';
import type { MCPPluginConfig } from './types';

const pluginLogger = createPluginLogger('mcp-plugin');

/**
 * Parse plugin configuration from tool config
 */
function parseConfig(toolConfig: Record<string, unknown>): MCPPluginConfig {
  return {
    servers: typeof toolConfig.servers === 'string' ? toolConfig.servers : '[]',
    // Held to the range the manifest gives
    discoveryTimeout: Math.max(
      5,
      Math.min(120, typeof toolConfig.discoveryTimeout === 'number' ? toolConfig.discoveryTimeout : 30)
    ),
    autoReconnect: toolConfig.autoReconnect !== false,
    maxReconnectAttempts:
      typeof toolConfig.maxReconnectAttempts === 'number' ? toolConfig.maxReconnectAttempts : 3,
  };
}

/**
 * Check if the plugin has valid configuration with at least one enabled server
 */
function hasValidConfiguration(toolConfig: Record<string, unknown>): boolean {
  const serversJson = typeof toolConfig.servers === 'string' ? toolConfig.servers : '[]';
  const { servers, errors } = parseServerConfigs(serversJson);

  // Need at least one enabled server
  const enabledServers = servers.filter((s) => s.enabled);
  return enabledServers.length > 0;
}

/** The configuration the connections were last set up from, or null before the first use. */
let appliedConfig: string | null = null;

/**
 * The setup under way, if any. Everyone else waits for it, so a server is never
 * connected twice. Wait with `while (setup) await setup.catch(...)` written out
 * where it is needed: behind an async helper, two waiters would both see no
 * setup and then both start one. A failure belongs to whoever started it.
 */
let setup: Promise<void> | null = null;

/** Set the connections up from `config`. Call only while no other setup is under way. */
function startSetup(config: MCPPluginConfig, serialized: string): Promise<void> {
  setup = connectionManager
    .initialize(config)
    .then(() => {
      appliedConfig = serialized;
    })
    .finally(() => {
      setup = null;
    });
  return setup;
}

/**
 * Bring the connections in line with the configuration: set them up on first
 * use or after any setting changed, otherwise retry the servers that are down.
 */
async function ensureInitialized(toolConfig: Record<string, unknown>): Promise<void> {
  const config = parseConfig(toolConfig);
  const serialized = JSON.stringify(config);

  try {
    while (setup) await setup.catch(() => undefined);

    if (appliedConfig === serialized) {
      await connectionManager.reconnectDisconnected();
      return;
    }

    // Nothing to connect, and nothing to disconnect either
    if (appliedConfig === null && config.servers === '[]') return;

    pluginLogger.debug('Setting up MCP connections', { firstUse: appliedConfig === null });
    await startSetup(config, serialized);
  } catch (error) {
    pluginLogger.error('Failed to initialize MCP plugin', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Plugin metadata
 */
const metadata: ToolMetadata = {
  toolName: 'mcp',
  displayName: 'MCP Server Connector',
  description: 'Connects to MCP servers and exposes their tools to LLMs',
  category: 'integration',
};

/**
 * MCP Server Connector Plugin Implementation
 *
 * Uses the standard multi-tool pattern with getToolDefinitions() and executeByName().
 * Dynamically provides tools from connected MCP servers.
 */
export const plugin: ToolPlugin = {
  metadata,

  /**
   * Get all tool definitions from connected MCP servers
   *
   * This is called by the tool registry to get all available tools.
   * Each MCP tool is exposed as a separate tool with the naming convention:
   * mcp_{servername}_{toolname}
   *
   * @param config User configuration for this plugin
   */
  async getToolDefinitions(config: Record<string, unknown>): Promise<UniversalTool[]> {
    // Set up on first use; retry servers that are down
    await ensureInitialized(config);

    const tools = connectionManager.getAllToolDefinitions();

    return tools;
  },

  /**
   * Validate input for any MCP tool
   *
   * Basic validation - detailed validation happens on the MCP server.
   */
  validateInput(input: unknown): boolean {
    return typeof input === 'object' && input !== null;
  },

  /**
   * Execute a specific tool by name
   *
   * Routes the execution to the appropriate MCP server based on the tool name prefix.
   */
  async executeByName(
    toolName: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    // Set up on first use; retry servers that are down
    await ensureInitialized(context.toolConfig);

    const result = await connectionManager.executeTool(toolName, input);

    return {
      success: result.success,
      result: result.content,
      error: result.error,
      formattedText: result.content,
      metadata: {
        serverId: result.serverId,
        originalToolName: result.originalToolName,
        executionTimeMs: result.executionTimeMs,
      },
    };
  },

  /**
   * Format results for LLM consumption
   *
   * If the MCP server returns JSON with a "content" field, extract it.
   * Otherwise, try to pretty-print JSON or return as-is.
   */
  formatResults(result: ToolExecutionResult): string {
    const text = result.formattedText ?? result.result;

    if (text === undefined || text === null) {
      if (result.error) {
        return `Error: ${result.error}`;
      }
      return '';
    }

    // If it's not a string, stringify it
    if (typeof text !== 'string') {
      return JSON.stringify(text, null, 2);
    }

    // Try to detect and parse JSON responses
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);

        // If it's an object with a "content" field, extract that
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (typeof parsed.content === 'string') {
            // Return the content, optionally with metadata
            let output = parsed.content;

            // Add metadata as a note if present
            const metadata: string[] = [];
            if (parsed.fuzzy_match) {
              metadata.push(`fuzzy matched`);
            }
            if (parsed.actual_path && parsed.actual_path !== parsed.requested_path) {
              metadata.push(`found at: ${parsed.actual_path}`);
            }

            if (metadata.length > 0) {
              output = `[Note: ${metadata.join(', ')}]\n\n${output}`;
            }

            return output;
          }
        }

        // For other JSON, pretty-print it
        return JSON.stringify(parsed, null, 2);
      } catch {
        // Not valid JSON, return as-is
      }
    }

    return text;
  },

  /**
   * Check if the plugin is properly configured
   *
   * Requires at least one enabled MCP server with valid configuration.
   */
  isConfigured(config: Record<string, unknown>): boolean {
    const isConfigured = hasValidConfiguration(config);

    return isConfigured;
  },

  /**
   * Get default configuration
   */
  getDefaultConfig(): Record<string, unknown> {
    return {
      servers: '[]',
      discoveryTimeout: 30,
      autoReconnect: true,
      maxReconnectAttempts: 3,
    };
  },

  /**
   * Handle configuration changes
   *
   * Reconfigures server connections when user settings change. A server that
   * is down is tried again even if its own entry did not change.
   */
  async onConfigurationChange(config: Record<string, unknown>): Promise<void> {
    const parsedConfig = parseConfig(config);

    try {
      while (setup) await setup.catch(() => undefined);
      await startSetup(parsedConfig, JSON.stringify(parsedConfig));
    } catch (error) {
      pluginLogger.error('Reconfiguration failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },

  /**
   * Get hierarchy information for tools provided by this plugin
   *
   * Returns metadata about which MCP server each tool came from,
   * allowing the UI to display tools grouped by server.
   */
  async getToolHierarchy(config: Record<string, unknown>): Promise<ToolHierarchyInfo[]> {
    // Set up on first use; retry servers that are down
    await ensureInitialized(config);
    return connectionManager.getToolHierarchy();
  },

  /**
   * Every tool inherits its server's configured `effect` (default `write`).
   */
  async getToolEffects(config: Record<string, unknown>): Promise<Record<string, ToolEffect>> {
    await ensureInitialized(config);
    return connectionManager.getToolEffects();
  },

  /**
   * Close every MCP server connection.
   *
   * The host calls this when the plugin leaves the tool registry (turned off,
   * upgraded or uninstalled). The module may be loaded again from the host's
   * cache, so the next use connects afresh.
   */
  async dispose(): Promise<void> {
    pluginLogger.debug('Disposing MCP plugin: closing server connections');
    await connectionManager.disconnectAll();
    // A setup that was under way has just been cut off; close whatever it still opened
    while (setup) {
      await setup.catch(() => undefined);
      await connectionManager.disconnectAll();
    }
    appliedConfig = null;
  },
};

// Export for standard plugin loading
const pluginExport = { plugin };
export default pluginExport;
