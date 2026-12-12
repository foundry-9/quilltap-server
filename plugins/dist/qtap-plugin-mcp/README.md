# MCP Server Connector Plugin

Connect to MCP (Model Context Protocol) servers via SSE and expose their tools to LLMs in Quilltap.

## Features

- **Dynamic Tool Discovery**: Automatically discovers tools from connected MCP servers
- **Multiple Servers**: Connect to multiple MCP servers simultaneously
- **Flexible Authentication**: Supports Bearer tokens, API keys, and custom headers
- **Auto-Reconnection**: Automatically reconnects on connection loss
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
| `timeout` | number | No | Connection timeout in seconds (default: 30) |
| `enabled` | boolean | No | Whether this server is active (default: true) |

### Plugin Settings

| Setting | Default | Description |
|---------|---------|-------------|
| Discovery Timeout | 30 | Seconds to wait for tool discovery |
| Auto-Reconnect | true | Reconnect automatically on connection loss |
| Max Reconnect Attempts | 3 | Maximum retry attempts (0 = unlimited) |

## How It Works

1. **Connection**: On initialization, the plugin connects to each enabled MCP server via SSE
2. **Discovery**: Sends `tools/list` JSON-RPC request to discover available tools
3. **Registration**: Each discovered tool is offered to Quilltap under its own name, or `{servername}_{toolname}` on a collision (see below)
4. **Execution**: When an LLM calls a tool, the plugin routes it to the appropriate server via `tools/call`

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

### Connection Errors

1. Verify the MCP server is running
2. Check authentication credentials
3. Review server logs for errors
4. Try increasing the timeout value

### Tool Execution Failures

1. Check tool input matches expected schema
2. Verify server is still connected
3. Review MCP server logs for errors

## Development

This plugin is part of the Quilltap core distribution. Source code is in `plugins/dist/qtap-plugin-mcp/`.

### Building

```bash
npm run build:plugins
```

### Files

- `index.ts` - Main plugin export
- `types.ts` - TypeScript type definitions
- `mcp-client.ts` - SSE client for single server
- `connection-manager.ts` - Multi-server management
- `tool-generator.ts` - Tool definition conversion and collision-aware naming
- `security.ts` - Server URL and header checks, config parsing
- `security.ts` - URL validation and sanitization
