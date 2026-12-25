/**
 * MCP Client
 *
 * Handles communication with a single MCP server using the official
 * @modelcontextprotocol/sdk. Supports both Streamable HTTP and SSE transports
 * with automatic fallback.
 *
 * In Docker (and in a self-managed VM with QUILLTAP_HOST_IP set), localhost
 * URLs need to be routed to the host machine. Unlike other providers where simple URL rewriting works, MCP
 * servers validate the HTTP Host header and reject requests from non-localhost
 * origins. We solve this with a custom fetch function that routes traffic to
 * the host gateway while preserving the original Host header.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';
import { rewriteLocalhostUrl, createPluginLogger } from '@quilltap/plugin-sdk/runtime';
import { sanitizeCustomHeaders } from './security';
import * as http from 'node:http';
import * as https from 'node:https';
import { Readable } from 'node:stream';
import type {
  MCPServerConfig,
  MCPConnectionState,
  MCPToolDefinition,
  MCPToolCallResult,
  MCPContentBlock,
} from './types';

const clientLogger = createPluginLogger('mcp-client');

/** Hostnames that refer to the local loopback */
const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Create a custom fetch function that preserves the original Host header
 * while routing traffic through the rewritten (Docker/VM gateway) hostname.
 *
 * Node.js's built-in fetch (undici) does NOT allow overriding the Host header —
 * it always uses the hostname from the URL. MCP servers validate the Host header
 * and reject requests from non-localhost origins (e.g., "host.docker.internal").
 *
 * This function uses Node.js http.request which gives full control over headers,
 * letting us route traffic to the gateway while keeping Host: localhost:PORT.
 *
 * @param targetHostname - The gateway hostname to route traffic to (e.g., "host.docker.internal")
 */
function createHostPreservingFetch(
  targetHostname: string
): (url: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.toString());

    // Save original host for the Host header (e.g., "localhost:3030")
    const originalHost = url.host;

    // Rewrite localhost variants to the gateway hostname
    if (LOCALHOST_HOSTS.has(url.hostname)) {
      url.hostname = targetHostname;
    }

    // Build request headers from init
    const reqHeaders: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((value, key) => {
          reqHeaders[key] = value;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [key, value] of init.headers) {
          reqHeaders[key] = value;
        }
      } else {
        Object.assign(reqHeaders, init.headers as Record<string, string>);
      }
    }

    // Preserve the original Host header so the MCP server sees localhost
    reqHeaders['Host'] = originalHost;

    // Extract body
    let body: string | Buffer | null = null;
    if (init?.body) {
      if (typeof init.body === 'string') {
        body = init.body;
      } else if (Buffer.isBuffer(init.body)) {
        body = init.body;
      } else if (init.body instanceof ArrayBuffer) {
        body = Buffer.from(init.body);
      } else if (init.body instanceof Uint8Array) {
        body = Buffer.from(init.body);
      }
    }

    const isHttps = url.protocol === 'https:';
    const httpModule = isHttps ? https : http;

    return new Promise<Response>((resolve, reject) => {
      const req = httpModule.request(
        {
          hostname: url.hostname,
          port: parseInt(url.port) || (isHttps ? 443 : 80),
          path: url.pathname + url.search,
          method: init?.method || 'GET',
          headers: reqHeaders,
        },
        (res) => {
          // Convert Node.js IncomingMessage to web ReadableStream
          const webStream = Readable.toWeb(
            res as unknown as Readable
          ) as ReadableStream<Uint8Array>;

          // Build response headers
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value) {
              if (Array.isArray(value)) {
                for (const v of value) {
                  responseHeaders.append(key, v);
                }
              } else {
                responseHeaders.set(key, value);
              }
            }
          }

          resolve(
            new Response(webStream, {
              status: res.statusCode ?? 500,
              statusText: res.statusMessage ?? '',
              headers: responseHeaders,
            })
          );
        }
      );

      req.on('error', reject);

      // Handle abort signal
      if (init?.signal) {
        if (init.signal.aborted) {
          req.destroy();
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        init.signal.addEventListener('abort', () => {
          req.destroy();
        });
      }

      if (body) {
        req.write(body);
      }
      req.end();
    });
  };
}

/** Seconds a server gets to connect, or to answer one tool call, when its entry names no `timeout`. */
const DEFAULT_SERVER_TIMEOUT_SECONDS = 30;

type MCPTransport = StreamableHTTPClientTransport | SSEClientTransport;

/** One open connection: the SDK client and the transport under it. */
interface Connection {
  id: number;
  client: Client;
  transport: MCPTransport;
  /** Tool calls still waiting for an answer on this connection */
  callsInFlight: number;
  /** Replaced by a newer connection; closes when its last call settles */
  retired: boolean;
  /** An SSE server's event stream dropped, and its session went with it */
  streamLost: boolean;
}

/** The server did not finish connecting in the time its entry allows. */
class ConnectTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`No connection within ${Math.round(timeoutMs / 1000)} seconds`);
    this.name = 'ConnectTimeoutError';
  }
}

/**
 * MCP Client for a single server
 *
 * Uses the official MCP SDK for protocol handling.
 */
export class MCPClient {
  private config: MCPServerConfig;
  private discoveryTimeoutMs: number;
  private connection: Connection | null = null;
  private lastConnectionId = 0;
  /** Moves on every `disconnect()`, so a connect it interrupted gives up instead of finishing. */
  private epoch = 0;
  private state: MCPConnectionState;

  constructor(config: MCPServerConfig, options: { discoveryTimeoutMs: number }) {
    this.config = config;
    this.discoveryTimeoutMs = options.discoveryTimeoutMs;
    this.state = {
      serverId: config.name,
      status: 'disconnected',
      tools: [],
      reconnectAttempts: 0,
    };
  }

  /** The server's own `timeout`: for connecting, and for each tool call. */
  private get serverTimeoutMs(): number {
    return (this.config.timeout ?? DEFAULT_SERVER_TIMEOUT_SECONDS) * 1000;
  }

  /** Change how long tool discovery may take, from the next discovery on. */
  setDiscoveryTimeout(discoveryTimeoutMs: number): void {
    this.discoveryTimeoutMs = discoveryTimeoutMs;
  }

  /** Forget earlier failures, so the next reconnection is due at once. */
  resetAttempts(): void {
    this.state.reconnectAttempts = 0;
    this.state.lastFailureAt = undefined;
  }

  /**
   * Get current connection state
   */
  getState(): MCPConnectionState {
    return { ...this.state };
  }

  /**
   * Get discovered tools
   */
  getTools(): MCPToolDefinition[] {
    return [...this.state.tools];
  }

  /**
   * Get server configuration
   */
  getConfig(): MCPServerConfig {
    return { ...this.config };
  }

  /**
   * Build request headers for the MCP server
   */
  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};

    // Add auth headers based on config
    switch (this.config.authType) {
      case 'bearer':
        if (this.config.bearerToken) {
          headers['Authorization'] = `Bearer ${this.config.bearerToken}`;
        }
        break;

      case 'api-key':
        if (this.config.apiKey) {
          const headerName = this.config.apiKeyHeader || 'X-API-Key';
          headers[headerName] = this.config.apiKey;
        }
        break;

      case 'custom-header':
        if (this.config.customHeaders) {
          const customHeaders = sanitizeCustomHeaders(this.config.customHeaders);
          if (customHeaders) {
            Object.assign(headers, customHeaders);
          }
        }
        break;
    }

    return headers;
  }

  /**
   * Connect to the MCP server
   *
   * Tries Streamable HTTP first, then falls back to SSE if that fails. The
   * server's `timeout` covers both tries together.
   *
   * In container environments, we provide a custom fetch function to the
   * MCP SDK transports that routes traffic to the host gateway while
   * preserving the original Host header (which MCP servers validate).
   */
  async connect(): Promise<void> {
    if (this.state.status === 'connected' || this.state.status === 'ready') {
      return;
    }

    const epoch = this.epoch;
    const deadline = Date.now() + this.serverTimeoutMs;
    this.state.status = 'connecting';
    const originalUrl = this.config.url;
    const resolvedUrl = rewriteLocalhostUrl(originalUrl);
    const wasRewritten = resolvedUrl !== originalUrl;

    clientLogger.debug('Connecting to MCP server', {
      serverId: this.config.name,
      originalUrl,
      resolvedUrl,
      wasRewritten,
    });

    // Use the ORIGINAL URL for the SDK transports — this preserves the
    // correct Host header (e.g., "localhost:3030"). If the URL was rewritten,
    // we provide a custom fetch that routes to the gateway while keeping the
    // original Host header intact.
    const url = new URL(originalUrl);
    const headers = this.buildHeaders();

    // Create a custom fetch for VM environments that preserves the Host header
    let customFetch: ((url: string | URL, init?: RequestInit) => Promise<Response>) | undefined;
    if (wasRewritten) {
      const resolvedParsed = new URL(resolvedUrl);
      customFetch = createHostPreservingFetch(resolvedParsed.hostname);
      clientLogger.info('Using host-preserving fetch for VM environment', {
        serverId: this.config.name,
        targetHostname: resolvedParsed.hostname,
        originalHost: url.host,
      });
    }

    const transportOptions = { requestInit: { headers }, fetch: customFetch };

    try {
      // Try Streamable HTTP first (newer protocol)
      try {
        await this.open(new StreamableHTTPClientTransport(url, transportOptions), epoch, deadline);

        clientLogger.debug('Connected via Streamable HTTP', {
          serverId: this.config.name,
        });
      } catch (streamableError) {
        // A server that never answered will not answer SSE either
        if (epoch !== this.epoch || streamableError instanceof ConnectTimeoutError) {
          throw streamableError;
        }

        // Fall back to SSE transport
        clientLogger.debug('Streamable HTTP failed, falling back to SSE', {
          serverId: this.config.name,
          error: streamableError instanceof Error ? streamableError.message : String(streamableError),
        });

        await this.open(new SSEClientTransport(url, transportOptions), epoch, deadline);

        clientLogger.debug('Connected via SSE', {
          serverId: this.config.name,
        });
      }

      this.state.status = 'connected';
      this.state.lastConnected = new Date();
    } catch (error) {
      await this.recordFailure('Failed to connect to MCP server', error, epoch);
      throw error;
    }
  }

  /**
   * Open one connection over `transport` and make it the current one.
   *
   * The SDK's request timeout does not cover opening an SSE stream or the
   * `initialized` notification, so the whole handshake has its own limit. A
   * transport that did not make it is closed: an SSE one would otherwise go
   * on dialling by itself.
   */
  private async open(transport: MCPTransport, epoch: number, deadline: number): Promise<void> {
    const client = new Client({ name: 'quilltap', version: '1.0.0' }, { capabilities: {} });
    const connection: Connection = {
      id: ++this.lastConnectionId,
      client,
      transport,
      callsInFlight: 0,
      retired: false,
      streamLost: false,
    };
    this.connection = connection;

    const remainingMs = Math.max(1, deadline - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ConnectTimeoutError(this.serverTimeoutMs)), remainingMs);
    });

    try {
      // The SDK's own timer is left longer, so the limit above is the one that fires
      await Promise.race([client.connect(transport, { timeout: remainingMs + 1000 }), timedOut]);
      if (epoch !== this.epoch) {
        throw new Error('Disconnected while connecting');
      }
    } catch (error) {
      await this.closeConnection(connection);
      throw error;
    } finally {
      clearTimeout(timer);
    }

    client.onerror = (error) => {
      if (error instanceof SseError && !connection.streamLost) {
        connection.streamLost = true;
        clientLogger.info('MCP server event stream dropped', {
          serverId: this.config.name,
          error: error.message,
        });
      }
    };
  }

  /** Close a connection's transport, and forget it if it is the current one. */
  private async closeConnection(connection: Connection): Promise<void> {
    if (this.connection === connection) {
      this.connection = null;
    }
    try {
      await connection.transport.close();
    } catch (error) {
      clientLogger.warn('Error closing transport', {
        serverId: this.config.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Let go of the current connection without cutting off the calls still
   * waiting on it; it closes with the last of them. On a dropped event stream
   * no answer can come, so that one closes now.
   */
  private async retireConnection(): Promise<void> {
    const connection = this.connection;
    if (!connection) return;
    this.connection = null;
    connection.retired = true;
    if (connection.callsInFlight === 0 || connection.streamLost) {
      await this.closeConnection(connection);
    }
  }

  /**
   * Note a failed connect or discovery and close what it left open. One that
   * `disconnect()` interrupted is not the server's failure and is not counted.
   */
  private async recordFailure(message: string, error: unknown, epoch: number): Promise<void> {
    if (epoch !== this.epoch) return;

    this.state.status = 'error';
    this.state.lastError = error instanceof Error ? error.message : String(error);
    this.state.lastFailureAt = Date.now();
    this.state.reconnectAttempts += 1;
    this.state.tools = [];

    clientLogger.error(message, {
      serverId: this.config.name,
      error: this.state.lastError,
      failuresInARow: this.state.reconnectAttempts,
    });

    if (this.connection) {
      await this.closeConnection(this.connection);
    }
  }

  /**
   * Discover tools from the MCP server
   */
  async discoverTools(): Promise<MCPToolDefinition[]> {
    const epoch = this.epoch;
    const connection = this.connection;
    if (!connection) {
      throw new Error('Not connected');
    }

    if (this.state.status !== 'connected' && this.state.status !== 'ready') {
      throw new Error(`Cannot discover tools (status: ${this.state.status})`);
    }

    this.state.status = 'discovering';

    try {
      const result = await connection.client.listTools(undefined, { timeout: this.discoveryTimeoutMs });
      if (epoch !== this.epoch) {
        throw new Error('Disconnected during tool discovery');
      }

      // Convert SDK tool format to our MCPToolDefinition format
      this.state.tools = (result.tools || []).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as MCPToolDefinition['inputSchema'],
      }));

      this.state.status = 'ready';
      this.state.lastError = undefined;
      this.resetAttempts();

      return this.state.tools;
    } catch (error) {
      await this.recordFailure('Tool discovery failed', error, epoch);
      throw error;
    }
  }

  /**
   * Call a tool on the MCP server
   *
   * The server's `timeout` limits how long one call may take.
   */
  async callTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<MCPToolCallResult> {
    const connection = this.connection;
    if (!connection) {
      throw new Error('Not connected');
    }

    if (this.state.status !== 'ready') {
      throw new Error(`Server not ready (status: ${this.state.status})`);
    }

    connection.callsInFlight += 1;
    let result: Awaited<ReturnType<Client['callTool']>>;
    try {
      result = await connection.client.callTool({ name: toolName, arguments: args }, undefined, {
        timeout: this.serverTimeoutMs,
      });
    } finally {
      connection.callsInFlight -= 1;
      if (connection.retired && connection.callsInFlight === 0) {
        await this.closeConnection(connection);
      }
    }

    // Type definition for SDK content blocks
    interface SDKContentBlock {
      type: string;
      text?: string;
      data?: string;
      mimeType?: string;
    }

    // Convert SDK result to our MCPToolCallResult format
    const sdkContent = (result.content || []) as SDKContentBlock[];
    const content: MCPContentBlock[] = sdkContent.map((block) => {
      if (block.type === 'text') {
        return { type: 'text' as const, text: block.text };
      } else if (block.type === 'image') {
        return {
          type: 'image' as const,
          data: block.data,
          mimeType: block.mimeType,
        };
      } else if (block.type === 'resource') {
        return {
          type: 'resource' as const,
          // Resource blocks have different structure
          text: JSON.stringify(block),
        };
      }
      // Unknown type, convert to text
      return { type: 'text' as const, text: JSON.stringify(block) };
    });

    const mcpResult: MCPToolCallResult = {
      content,
      isError: result.isError === true,
    };

    return mcpResult;
  }

  /**
   * Connect on a new session and discover the server's tools
   *
   * Used for the first connection, and again when the session has gone stale
   * or the server was away.
   */
  async reconnect(): Promise<void> {
    clientLogger.info('Connecting to MCP server on a new session', {
      serverId: this.config.name,
      previousStatus: this.state.status,
    });

    const epoch = this.epoch;
    await this.retireConnection();
    if (epoch !== this.epoch) {
      throw new Error('Disconnected while reconnecting');
    }
    this.state.status = 'disconnected';
    await this.connect();
    await this.discoverTools();
  }

  /**
   * Which connection is current; a new one gets a new number. A caller whose
   * call failed compares it to see whether another call already reconnected.
   */
  getConnectionId(): number | null {
    return this.connection?.id ?? null;
  }

  /**
   * Note that a call found connection `connectionId` broken, so the next use
   * reconnects. Does nothing if that connection was already replaced.
   */
  async markDisconnected(error: unknown, connectionId: number | null): Promise<void> {
    if (!this.connection || this.connection.id !== connectionId) return;
    this.state.status = 'error';
    this.state.lastError = error instanceof Error ? error.message : String(error);
    clientLogger.debug('MCP connection marked as lost', {
      serverId: this.config.name,
      error: this.state.lastError,
    });
    await this.retireConnection();
  }

  /**
   * Disconnect from the MCP server
   */
  async disconnect(): Promise<void> {
    this.epoch += 1;
    this.state.status = 'disconnected';
    this.state.tools = [];
    if (this.connection) {
      await this.closeConnection(this.connection);
    }
  }

  /**
   * Whether the server needs a new connection: it failed or was lost, or its
   * event stream dropped.
   */
  needsReconnect(): boolean {
    return (
      this.state.status === 'error' ||
      this.state.status === 'disconnected' ||
      this.connection?.streamLost === true
    );
  }

  /**
   * Check if connected and ready
   */
  isReady(): boolean {
    return this.state.status === 'ready';
  }

  /**
   * Check if connected (but not necessarily ready)
   */
  isConnected(): boolean {
    return (
      this.state.status === 'connected' ||
      this.state.status === 'discovering' ||
      this.state.status === 'ready'
    );
  }
}
