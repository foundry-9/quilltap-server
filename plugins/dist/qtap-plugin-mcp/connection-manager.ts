/**
 * MCP Connection Manager
 *
 * Manages multiple MCP server connections and provides a unified interface
 * for tool discovery, execution, and lifecycle management.
 */

import { createPluginLogger, isReservedToolName } from '@quilltap/plugin-sdk/runtime';
import type { ToolEffect, UniversalTool } from '@quilltap/plugin-sdk';
import { classifyCallFailure } from './call-failure';
import { MCPClient } from './mcp-client';
import { parseServerConfigs } from './security';
import { convertToolsWithCollisionHandling } from './tool-generator';
import type {
  MCPServerConfig,
  MCPPluginConfig,
  MCPConnectionState,
  ToolMapping,
  MCPToolCallResult,
} from './types';

const managerLogger = createPluginLogger('mcp-connection-manager');

/** Wait after a first failed connection; it doubles with each further failure in a row. */
const FIRST_RETRY_DELAY_MS = 5_000;
/** The longest that wait grows while failures stay under `maxReconnectAttempts`. */
const MAX_RETRY_DELAY_MS = 60_000;
/** The wait once a server has failed `maxReconnectAttempts` times in a row. */
const SLOW_RETRY_DELAY_MS = 5 * 60_000;
/**
 * How long a use of the plugin waits for a server being retried. The attempt
 * goes on after that, and its tools appear at a later use; a server that is
 * away does not hold up every message.
 */
const RETRY_WAIT_MS = 5_000;

/** How long to leave a server alone after its last failed connection. */
function retryDelayMs(failuresInARow: number, maxReconnectAttempts: number): number {
  if (failuresInARow === 0) return 0;
  if (maxReconnectAttempts > 0 && failuresInARow >= maxReconnectAttempts) return SLOW_RETRY_DELAY_MS;
  return Math.min(FIRST_RETRY_DELAY_MS * 2 ** (failuresInARow - 1), MAX_RETRY_DELAY_MS);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A connection attempt under way for one client. */
interface ConnectAttempt {
  startedAt: number;
  /** Resolves true when the server ended up ready; never rejects */
  done: Promise<boolean>;
}

/**
 * Connection Manager for multiple MCP servers
 *
 * Provides:
 * - Multi-server connection management
 * - Unified tool discovery across all servers
 * - Tool execution routing to appropriate server
 * - Reconnection of servers that were down, restarted or lost, with back-off
 */
export class MCPConnectionManager {
  private clients: Map<string, MCPClient> = new Map();
  private attempts: Map<MCPClient, ConnectAttempt> = new Map();
  private toolIndex: Map<string, ToolMapping> = new Map();
  private allTools: UniversalTool[] = [];
  private config: MCPPluginConfig = {
    servers: '[]',
    discoveryTimeout: 30,
    autoReconnect: true,
    maxReconnectAttempts: 3,
  };
  private initialized = false;

  /**
   * Set the connections up from a configuration, on first use or after any
   * setting changed
   */
  async initialize(config: Partial<MCPPluginConfig>): Promise<void> {
    this.config = { ...this.config, ...config };

    managerLogger.info('Initializing MCP connection manager', {
      discoveryTimeout: this.config.discoveryTimeout,
      autoReconnect: this.config.autoReconnect,
      maxReconnectAttempts: this.config.maxReconnectAttempts,
    });

    await this.reconfigure();
    this.initialized = true;
  }

  /**
   * Bring the connections in line with the current configuration
   *
   * Disconnects from removed servers, connects to new and changed ones, and
   * tries again any that is down: changing a setting is a request to retry.
   * Servers connect side by side, so one that is away does not add its
   * timeout to the others'.
   */
  private async reconfigure(): Promise<void> {
    managerLogger.info('Reconfiguring MCP servers');

    // Parse server configurations
    const { servers, errors } = parseServerConfigs(this.config.servers);

    if (errors.length > 0) {
      managerLogger.warn('Server configuration errors', { errors });
    }

    // Enabled servers by name; of two entries with one name the last counts
    const enabledServers = new Map<string, MCPServerConfig>();
    for (const server of servers) {
      if (!server.enabled) continue;
      if (enabledServers.has(server.name)) {
        managerLogger.warn('Two MCP servers share a name; the later entry is used', { serverId: server.name });
      }
      enabledServers.set(server.name, server);
    }

    const discoveryTimeoutMs = this.config.discoveryTimeout * 1000;
    const work: Promise<unknown>[] = [];

    // Disconnect from servers that are no longer configured
    for (const [serverId, client] of [...this.clients]) {
      if (!enabledServers.has(serverId)) {
        managerLogger.info('Disconnecting removed server', { serverId });
        this.clients.delete(serverId);
        work.push(client.disconnect());
      }
    }

    // Connect to new and changed servers, and to unchanged ones that are down
    for (const [serverId, serverConfig] of enabledServers) {
      const existing = this.clients.get(serverId);

      if (existing && JSON.stringify(existing.getConfig()) === JSON.stringify(serverConfig)) {
        existing.setDiscoveryTimeout(discoveryTimeoutMs);
        if (!existing.isReady() || existing.needsReconnect()) {
          existing.resetAttempts();
          work.push(this.connectClient(existing));
        }
        continue;
      }

      if (existing) {
        managerLogger.info('Server config changed, reconnecting', { serverId });
        work.push(existing.disconnect());
      }
      const client = new MCPClient(serverConfig, { discoveryTimeoutMs });
      this.clients.set(serverId, client);
      work.push(this.connectClient(client));
    }

    await Promise.all(work);

    // Rebuild tool index
    await this.rebuildToolIndex();
  }

  /**
   * Connect a client on a new session and take up its tools; the only place
   * one is connected. Whoever asks while an attempt is under way shares it.
   */
  private connectClient(client: MCPClient): Promise<boolean> {
    const underWay = this.attempts.get(client);
    if (underWay) return underWay.done;

    const { serverId, status, reconnectAttempts } = client.getState();
    managerLogger.debug('Connecting to MCP server', {
      serverId,
      previousStatus: status,
      failuresInARow: reconnectAttempts,
    });

    const run = async (): Promise<boolean> => {
      try {
        await client.reconnect();
        managerLogger.info('Server connected and tools discovered', {
          serverId,
          toolCount: client.getTools().length,
        });
      } catch (error) {
        managerLogger.warn('Failed to connect to server', { serverId, error: errorText(error) });
      } finally {
        this.attempts.delete(client);
      }
      await this.rebuildToolIndex();
      return client.isReady();
    };

    const attempt: ConnectAttempt = { startedAt: Date.now(), done: run() };
    this.attempts.set(client, attempt);
    return attempt.done;
  }

  /** Whether a client that is down may be tried again now. */
  private isRetryDue(client: MCPClient): boolean {
    const { reconnectAttempts, lastFailureAt } = client.getState();
    return Date.now() - (lastFailureAt ?? 0) >= retryDelayMs(reconnectAttempts, this.config.maxReconnectAttempts);
  }

  /**
   * Retry the servers that are down and due
   *
   * Runs at every use of the plugin, so failures back off, and the wait here
   * is short (see `RETRY_WAIT_MS`). Does nothing when Auto-Reconnect is off.
   */
  async reconnectDisconnected(): Promise<void> {
    if (!this.config.autoReconnect) return;

    for (const client of this.clients.values()) {
      if (!this.attempts.has(client) && client.needsReconnect() && this.isRetryDue(client)) {
        void this.connectClient(client);
      }
    }

    const underWay = [...this.attempts.values()];
    if (underWay.length === 0) return;

    // Counted from the attempt's start, so several uses in one turn share the wait
    const waitUntil = Math.max(...underWay.map((attempt) => attempt.startedAt)) + RETRY_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitedLongEnough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, waitUntil - Date.now()));
    });
    await Promise.race([Promise.all(underWay.map((attempt) => attempt.done)), waitedLongEnough]);
    clearTimeout(timer);
  }

  /**
   * Rebuild the unified tool index from all connected servers
   *
   * Uses collision-aware naming:
   * - Tools use their original name by default
   * - If multiple servers have same tool name, prefix with server name
   */
  private async rebuildToolIndex(): Promise<void> {
    this.allTools = [];
    this.toolIndex.clear();

    // Collect tools from all ready servers. One that is just being reconnected
    // keeps the tools it had until the attempt is over.
    const serverTools = new Map<string, { displayName: string; tools: import('./types').MCPToolDefinition[] }>();

    for (const [serverId, client] of this.clients) {
      if (!client.isReady() && !this.attempts.has(client)) continue;

      const config = client.getConfig();
      serverTools.set(serverId, {
        displayName: config.displayName,
        tools: client.getTools(),
      });
    }

    // Convert with collision detection across all servers. A tool named like
    // one of Quilltap's own is renamed with its server's prefix (the host
    // would refuse it under its own name); one whose prefixed name is
    // reserved too is left out.
    const { tools, mappings, skipped } = convertToolsWithCollisionHandling(serverTools, isReservedToolName);

    for (const tool of skipped) {
      managerLogger.warn('MCP tool left out: its name is reserved for a Quilltap tool even with the server prefix', tool);
    }

    this.allTools = tools;

    for (const mapping of mappings) {
      this.toolIndex.set(mapping.quilltapName, mapping);
    }

    managerLogger.info('Tool index rebuilt', {
      totalTools: this.allTools.length,
      servers: Array.from(this.clients.keys()),
      toolNames: this.allTools.map(t => t.function.name),
    });
  }

  /**
   * Get all available tools from all connected servers
   */
  getAllToolDefinitions(): UniversalTool[] {
    return [...this.allTools];
  }

  /**
   * Get a client by server ID
   */
  getClient(serverId: string): MCPClient | null {
    return this.clients.get(serverId) || null;
  }

  /**
   * Get tool mapping by Quilltap tool name
   */
  getToolMapping(quilltapToolName: string): ToolMapping | null {
    return this.toolIndex.get(quilltapToolName) || null;
  }

  /**
   * Execute a tool by its Quilltap name
   *
   * Looks up the tool in the index to get the server and original MCP name.
   *
   * With Auto-Reconnect on, a call the server certainly did not run (its
   * session was gone, or it could not be reached) is sent once more after
   * reconnecting. A call that broke off midway is not: the server may have
   * run it. With Auto-Reconnect off the connection is left as it is, since a
   * server without sessions carries on after a restart.
   */
  async executeTool(
    quilltapToolName: string,
    args: Record<string, unknown>
  ): Promise<{
    success: boolean;
    content?: string;
    error?: string;
    serverId: string;
    originalToolName: string;
    executionTimeMs: number;
  }> {
    const startTime = Date.now();

    // Look up tool in index
    const mapping = this.toolIndex.get(quilltapToolName);
    if (!mapping) {
      const down = [...this.clients].filter(([, client]) => !client.isReady()).map(([id]) => id);
      return {
        success: false,
        error:
          `Unknown MCP tool: ${quilltapToolName}` +
          (down.length > 0 ? ` (MCP servers not connected right now: ${down.join(', ')})` : ''),
        serverId: '',
        originalToolName: '',
        executionTimeMs: Date.now() - startTime,
      };
    }

    const { serverId, mcpName } = mapping;
    const failed = (error: string) => ({
      success: false,
      error,
      serverId,
      originalToolName: mcpName,
      executionTimeMs: Date.now() - startTime,
    });

    // Get the client for this server
    const client = this.clients.get(serverId);
    if (!client) {
      return failed(`MCP server not found: ${serverId}`);
    }

    const { autoReconnect } = this.config;

    if (!client.isReady() || (autoReconnect && client.needsReconnect())) {
      if (autoReconnect && (this.attempts.has(client) || this.isRetryDue(client))) {
        await this.connectClient(client);
      }
      if (!client.isReady()) {
        const { status, lastError } = client.getState();
        return failed(`MCP server not ready: ${serverId} (status: ${status}${lastError ? `, ${lastError}` : ''})`);
      }
    }

    for (let retried = false; ; retried = true) {
      if (!client.getTools().some((tool) => tool.name === mcpName)) {
        return failed(`MCP server ${serverId} no longer offers the tool ${mcpName}`);
      }

      const connectionId = client.getConnectionId();
      try {
        // Execute the tool using the original MCP name
        const result = await client.callTool(mcpName, args);

        // Format content from response
        const content = this.formatMCPContent(result);

        if (retried) {
          managerLogger.info('Tool call succeeded after reconnect', { serverId, toolName: mcpName });
        }

        return {
          success: !result.isError,
          content,
          error: result.isError ? content : undefined,
          serverId,
          originalToolName: mcpName,
          executionTimeMs: Date.now() - startTime,
        };
      } catch (error) {
        const failure = classifyCallFailure(error);
        managerLogger.warn('MCP tool call failed', {
          serverId,
          toolName: mcpName,
          failure,
          retried,
          error: errorText(error),
        });

        if (failure === 'other') {
          return failed(errorText(error));
        }

        if (!autoReconnect) {
          return failed(
            failure === 'lost'
              ? `The connection to MCP server ${serverId} was lost during the call, so the tool may or may not have run (${errorText(error)})`
              : `${errorText(error)} (Auto-Reconnect is off in the MCP connector's settings, so Quilltap did not reconnect to ${serverId})`
          );
        }

        if (failure === 'lost' || retried) {
          await client.markDisconnected(error, connectionId);
          return failed(
            failure === 'lost'
              ? `The connection to MCP server ${serverId} was lost during the call. The tool may or may not have run, so the call was not repeated (${errorText(error)})`
              : errorText(error)
          );
        }

        // Another call may have reconnected while this one was failing
        const alreadyReplaced = client.isReady() && client.getConnectionId() !== connectionId;
        if (!alreadyReplaced && !(await this.connectClient(client))) {
          return failed(
            `Could not reconnect to MCP server ${serverId}: ${client.getState().lastError ?? errorText(error)}`
          );
        }
      }
    }
  }

  /**
   * Format MCP response content as a string
   */
  private formatMCPContent(result: MCPToolCallResult): string {
    if (!result.content || result.content.length === 0) {
      return '';
    }

    const parts: string[] = [];

    for (const block of result.content) {
      switch (block.type) {
        case 'text':
          if (block.text) {
            parts.push(block.text);
          }
          break;

        case 'image':
          if (block.data && block.mimeType) {
            parts.push(`[Image: ${block.mimeType}]`);
          }
          break;

        case 'resource':
          parts.push(`[Resource: ${block.mimeType || 'unknown type'}]`);
          break;
      }
    }

    return parts.join('\n');
  }

  /**
   * Get connection states for all servers
   */
  getConnectionStates(): MCPConnectionState[] {
    return Array.from(this.clients.values()).map((client) => client.getState());
  }

  /**
   * Get statistics about the connection manager
   */
  getStats(): {
    initialized: boolean;
    serverCount: number;
    readyCount: number;
    toolCount: number;
    servers: Array<{ serverId: string; status: string; toolCount: number }>;
  } {
    const servers = Array.from(this.clients.entries()).map(([serverId, client]) => ({
      serverId,
      status: client.getState().status,
      toolCount: client.getTools().length,
    }));

    return {
      initialized: this.initialized,
      serverCount: this.clients.size,
      readyCount: servers.filter((s) => s.status === 'ready').length,
      toolCount: this.allTools.length,
      servers,
    };
  }

  /**
   * Disconnect from all servers
   *
   * Called through the plugin's `dispose()` when the host unloads the plugin
   * (turned off, upgraded, uninstalled). One server failing to close does not
   * keep the others open.
   */
  async disconnectAll(): Promise<void> {
    managerLogger.info('Disconnecting all MCP servers', { servers: Array.from(this.clients.keys()) });

    for (const [serverId, client] of this.clients) {
      try {
        await client.disconnect();
        managerLogger.debug('MCP server disconnected', { serverId });
      } catch (error) {
        managerLogger.warn('MCP server did not disconnect cleanly', {
          serverId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.clients.clear();
    this.toolIndex.clear();
    this.allTools = [];
    this.initialized = false;
  }

  /**
   * Check if any servers are connected and ready
   */
  hasReadyServers(): boolean {
    for (const client of this.clients.values()) {
      if (client.isReady()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get tool hierarchy information for all tools
   *
   * Returns metadata about which server each tool came from,
   * for hierarchical display in the UI.
   */
  getToolHierarchy(): Array<{ toolId: string; subgroupId: string; subgroupDisplayName: string }> {
    const hierarchy: Array<{ toolId: string; subgroupId: string; subgroupDisplayName: string }> = [];

    for (const [quilltapName, mapping] of this.toolIndex) {
      const client = this.clients.get(mapping.serverId);
      const config = client?.getConfig();

      hierarchy.push({
        toolId: quilltapName,
        subgroupId: mapping.serverId,
        subgroupDisplayName: config?.displayName || mapping.serverId,
      });
    }

    return hierarchy;
  }

  /**
   * Each discovered tool's effect, inherited from its server's configured
   * `effect` (default `write`).
   */
  getToolEffects(): Record<string, ToolEffect> {
    const effects: Record<string, ToolEffect> = {};
    for (const [quilltapName, mapping] of this.toolIndex) {
      const config = this.clients.get(mapping.serverId)?.getConfig();
      effects[quilltapName] = config?.effect ?? 'write';
    }
    return effects;
  }
}

// Singleton instance for the plugin
export const connectionManager = new MCPConnectionManager();
