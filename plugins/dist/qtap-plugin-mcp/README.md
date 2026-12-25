# MCP Server Connector Plugin

Connect to MCP (Model Context Protocol) servers via SSE and expose their tools to LLMs in Quilltap.

## Features

- **Dynamic Tool Discovery**: Automatically discovers tools from connected MCP servers
- **Multiple Servers**: Connect to multiple MCP servers simultaneously
- **Flexible Authentication**: Supports Bearer tokens, API keys, and custom headers
- **Auto-Reconnection**: Reconnects to a server that was not running at first, was restarted or lost its connection
- **Collision-aware naming**: Tools keep their own names; a name shared with another server, or with one of Quilltap's own tools, gets the server's name as a prefix

## Configuration

Configure MCP servers in **Settings > Tools tab > MCP Server Connector**.

### Server Configuration Format

The `servers` field accepts a JSON array of server configurations:

```json
[
  {
    "name": "filesystem",
    "displayName": "Local Filesystem",
    "url": "http://localhost:3001/sse",
    "authType": "none",
    "enabled": true
  },
  {
    "name": "github",
    "displayName": "GitHub API",
    "url": "https://mcp-github.example.com/sse",
    "authType": "bearer",
    "bearerToken": "ghp_xxxxxxxxxxxx",
    "enabled": true
  },
  {
    "name": "internal",
    "displayName": "Internal API",
    "url": "https://internal.company.com/mcp/sse",
    "authType": "api-key",
    "apiKey": "sk-xxxxxxxxxxxx",
    "apiKeyHeader": "X-API-Key",
    "enabled": true
  }
]
```

### Configuration Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Unique identifier (used as tool prefix) |
| `displayName` | string | No | Human-readable name for UI |
| `url` | string | Yes | MCP server SSE endpoint URL |
| `authType` | string | Yes | Authentication type: `none`, `bearer`, `api-key`, or `custom-header` |
| `bearerToken` | string | For bearer | Bearer token for authentication |
| `apiKey` | string | For api-key | API key value |
| `apiKeyHeader` | string | For api-key | Header name (default: `X-API-Key`) |
| `customHeaders` | string | For custom-header | JSON object of custom headers |
| `timeout` | number | No | Seconds allowed for connecting, and for each tool call (5 to 120, default: 30) |
| `enabled` | boolean | No | Whether this server is active (default: true) |

### Plugin Settings

| Setting | Default | Description |
|---------|---------|-------------|
| Discovery Timeout | 30 | Seconds a connected server gets to list its tools (5 to 120) |
| Auto-Reconnect | true | Reconnect automatically (see below) |
| Max Reconnect Attempts | 3 | Failed attempts in a row before a server is tried only every 5 minutes (0 = never slow down) |

## How It Works

1. **Connection**: On initialization, the plugin connects to each enabled MCP server via SSE
2. **Discovery**: Sends `tools/list` JSON-RPC request to discover available tools
3. **Registration**: Each discovered tool is offered to Quilltap under its own name, or `{servername}_{toolname}` on a collision (see below)
4. **Execution**: When an LLM calls a tool, the plugin routes it to the appropriate server via `tools/call`

## Reconnecting

With Auto-Reconnect on:

- Each use of the plugin retries the servers that are down. After a failure a server is left alone for 5 seconds, then 10, 20 and so on up to 60; after Max Reconnect Attempts failures in a row, for 5 minutes. It is never given up on. A use waits at most 5 seconds for a retry; the attempt goes on in the background and the tools appear at a later use.
- A tool call that finds its session gone (the server was restarted) or the server unreachable reconnects and is sent once more, since the tool did not run.
- A call whose connection breaks midway is not sent again, because the tool may have run. Neither is one that takes longer than the server's `timeout`. A broken connection is replaced at the next use.

With Auto-Reconnect off, none of this happens. A server without sessions still works after a restart; one with sessions does not.

Changing any setting retries every server that is down, at once. Turning the plugin off and on connects them all afresh.

## Tool Naming Convention

A tool keeps its own name (lowercased, with anything but letters, digits and `_` turned into `_`). It gets its server's `name` as a prefix only when the name collides:

- with a tool of the same name on another configured server: `read_file` on servers `filesystem` and `backup` becomes `filesystem_read_file` and `backup_read_file`;
- with one of Quilltap's own tools, asked of the host through `isReservedToolName` (`@quilltap/plugin-sdk/runtime`): `search` on server `notes` becomes `notes_search`.

A tool whose prefixed name is reserved too is left out, with a warning in the log, since the host would refuse it. The model calls the Quilltap name; the server receives its own.

## Shutting down

The plugin's `dispose()` closes every server connection. The host calls it when the plugin is turned off, upgraded or uninstalled; the next use after that connects again.

## Security

- **Operator-chosen servers**: Only the servers you configure are contacted, so local and private addresses are allowed (MCP servers often run on your own machine); the model cannot choose a URL
- **Protocol Restriction**: Only HTTP and HTTPS are allowed
- **Header Sanitization**: Dangerous headers (Host, Cookie, etc.) are filtered
- **Credential Handling**: Auth tokens are never logged

## MCP Protocol

This plugin implements the [Model Context Protocol](https://modelcontextprotocol.io/) specification:

- Transport: Server-Sent Events (SSE)
- Message Format: JSON-RPC 2.0
- Methods: `tools/list`, `tools/call`

## Troubleshooting

### Tools Not Appearing

1. Check server configuration is valid JSON
2. Verify server URL is accessible
3. Check server status in logs (`logs/combined.log`)
4. Ensure at least one server has `enabled: true`
5. If the server was started after Quilltap, its tools appear at a later message (up to 5 minutes after several failed attempts); see Reconnecting

### Connection Errors

1. Verify the MCP server is running
2. Check authentication credentials
3. Review server logs for errors
4. Try increasing the server's `timeout`

### Tool Execution Failures

1. Check tool input matches expected schema
2. Verify server is still connected
3. Review MCP server logs for errors
4. If a slow tool times out, raise the server's `timeout` (up to 120 seconds)

## Development

This plugin is part of the Quilltap core distribution. Source code is in `plugins/dist/qtap-plugin-mcp/`.

### Building

```bash
npm run build:plugins
```

### Files

- `index.ts` - Main plugin export
- `types.ts` - TypeScript type definitions
- `mcp-client.ts` - Client for a single server (Streamable HTTP, then SSE)
- `connection-manager.ts` - Multi-server management and reconnecting
- `call-failure.ts` - Why a tool call failed, and whether it may be repeated
- `tool-generator.ts` - Tool definition conversion and collision-aware naming
- `security.ts` - Server URL and header checks, config parsing
- `security.ts` - URL validation and sanitization
