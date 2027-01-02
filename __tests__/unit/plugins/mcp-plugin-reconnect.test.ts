/**
 * MCP servers that are down at first use, or restarted (#871).
 *
 * The plugin's source against real MCP SDK servers on 127.0.0.1: a server
 * started late gets its tools, a restarted one is reconnected, and the
 * configured timeouts are applied. The clock is moved by hand where a
 * back-off has to pass.
 */

import '../../helpers/native-fetch'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { StreamableHTTPError as HttpError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js'
import type { ToolExecutionContext, ToolPlugin } from '@quilltap/plugin-sdk'
import { createTestHost, type TestHost } from '@quilltap/plugin-sdk/testing'
import { classifyCallFailure } from '@/plugins/dist/qtap-plugin-mcp/call-failure'
import { connectionManager } from '@/plugins/dist/qtap-plugin-mcp/connection-manager'
import { MCPClient } from '@/plugins/dist/qtap-plugin-mcp/mcp-client'
import { createLLMProvider } from '@/lib/llm'
import { toolRegistry } from '@/lib/plugins/tool-registry'
import { getRepositories } from '@/lib/repositories/factory'
import { buildTools } from '@/lib/services/chat-message/streaming.service'
import { fakeRepositories } from '../../helpers/fake-repositories'

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }))

// The source, not the committed bundle (`index` resolves to `index.js` first)
const { plugin } = require('@/plugins/dist/qtap-plugin-mcp/index.ts') as { plugin: ToolPlugin }

interface TestServer {
  port: number
  /** Sessions opened since it started */
  sessions: number
  /** Tool calls that ran */
  calls: string[]
  stop(): Promise<void>
}

interface ServerOptions {
  port?: number
  tools?: string[]
  /** What a call does before it answers; `drop` cuts the connection */
  onCall?: (name: string, drop: () => void) => Promise<void> | void
  /** What the list of tools waits for before it is answered */
  onList?: () => Promise<void>
  sse?: boolean
}

const running = new Set<TestServer>()

async function startServer(options: ServerOptions = {}): Promise<TestServer> {
  const tools = options.tools ?? ['fetch_book']
  const sessions = new Map<string, { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> }>()
  let lastCallResponse: http.ServerResponse | undefined

  const newMcp = () => {
    const mcp = new Server({ name: 'library', version: '1.0.0' }, { capabilities: { tools: {} } })
    mcp.setRequestHandler(ListToolsRequestSchema, async () => {
      await options.onList?.()
      return { tools: tools.map((name) => ({ name, description: name, inputSchema: { type: 'object' as const } })) }
    })
    mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
      self.calls.push(request.params.name)
      await options.onCall?.(request.params.name, () => lastCallResponse?.destroy())
      return { content: [{ type: 'text' as const, text: `ran ${request.params.name}` }] }
    })
    return mcp
  }

  const server = http.createServer(async (req, res) => {
    if (options.sse) {
      if (req.method === 'GET') {
        const transport = new SSEServerTransport('/messages', res)
        self.sessions += 1
        sessions.set(transport.sessionId, { handle: (rq, rs) => transport.handlePostMessage(rq, rs) })
        await newMcp().connect(transport)
        return
      }
      const session = sessions.get(new URL(req.url ?? '/', 'http://x').searchParams.get('sessionId') ?? '')
      if (!session) {
        res.writeHead(404).end('Session not found')
        return
      }
      await session.handle(req, res)
      return
    }
    if (req.method === 'POST') lastCallResponse = res
    const id = req.headers['mcp-session-id'] as string | undefined
    if (id && !sessions.has(id)) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }))
      return
    }
    if (id) {
      await sessions.get(id)!.handle(req, res)
      return
    }
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId: string) => {
        self.sessions += 1
        sessions.set(sessionId, { handle: (rq, rs) => transport.handleRequest(rq, rs) })
      },
    })
    await newMcp().connect(transport)
    await transport.handleRequest(req, res)
  })

  const self: TestServer = {
    port: 0,
    sessions: 0,
    calls: [],
    stop: async () => {
      running.delete(self)
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      // Let this process's fetch notice that its idle sockets were closed
      await new Promise((resolve) => setTimeout(resolve, 100))
    },
  }
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  self.port = (server.address() as AddressInfo).port
  running.add(self)
  return self
}

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const server = await startServer()
  await server.stop()
  return server.port
}

const configFor = (port: number, settings: Record<string, unknown> = {}, entry: Record<string, unknown> = {}) => ({
  servers: JSON.stringify([{ name: 'library', url: `http://127.0.0.1:${port}/mcp`, authType: 'none', ...entry }]),
  discoveryTimeout: 30,
  autoReconnect: true,
  maxReconnectAttempts: 3,
  ...settings,
})

const offered = async (config: Record<string, unknown>) =>
  (await plugin.getToolDefinitions(config)).map((t) => t.function.name)

const call = (config: Record<string, unknown>, tool = 'fetch_book') =>
  plugin.executeByName(tool, {}, { toolConfig: config } as unknown as ToolExecutionContext)

describe('MCP servers that come and go', () => {
  let host: TestHost
  let clockMs = 0
  const realNow = Date.now
  const passTime = (ms: number) => {
    clockMs += ms
  }

  beforeEach(() => {
    host = createTestHost()
    clockMs = 0
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockMs)
  })

  afterEach(async () => {
    await plugin.dispose?.()
    for (const server of [...running]) await server.stop()
    jest.restoreAllMocks()
    host.withdraw()
  })

  it('offers the tools of a server that starts after the first use', async () => {
    const port = await freePort()
    const config = configFor(port)
    expect(await offered(config)).toEqual([])

    await startServer({ port })
    passTime(5_000)
    expect(await offered(config)).toEqual(['fetch_book'])
    expect(await call(config)).toMatchObject({ success: true, result: 'ran fetch_book' })
  })

  it('backs off between tries, then slows down after the configured number of failures but never stops', async () => {
    const port = await freePort()
    const config = configFor(port, { maxReconnectAttempts: 2 })
    const reconnect = jest.spyOn(MCPClient.prototype, 'reconnect')

    await offered(config)
    await offered(config)
    expect(reconnect).toHaveBeenCalledTimes(1)

    passTime(5_000)
    await offered(config)
    expect(reconnect).toHaveBeenCalledTimes(2)

    passTime(60_000)
    await offered(config)
    expect(reconnect).toHaveBeenCalledTimes(2)

    await startServer({ port })
    passTime(5 * 60_000)
    expect(await offered(config)).toEqual(['fetch_book'])
  })

  it('tries a server again at once when a setting changes', async () => {
    const port = await freePort()
    await offered(configFor(port))
    await startServer({ port })
    expect(await offered(configFor(port, { maxReconnectAttempts: 5 }))).toEqual(['fetch_book'])
  })

  it('does not wait long for a server that stays silent, and picks its tools up later', async () => {
    const port = await freePort()
    const config = configFor(port)
    await offered(config)

    let answer = () => {}
    const silent = new Promise<void>((resolve) => (answer = resolve))
    const original = MCPClient.prototype.reconnect
    jest.spyOn(MCPClient.prototype, 'reconnect').mockImplementation(async function (this: MCPClient) {
      await silent
      return original.call(this)
    })
    await startServer({ port })
    passTime(5_000)
    const started = realNow()
    expect(await offered(config)).toEqual([])
    expect(realNow() - started).toBeLessThan(15_000)

    answer()
    while (!connectionManager.hasReadyServers()) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await offered(config)).toEqual(['fetch_book'])
  })

  it('reconnects and repeats the call when the server was restarted', async () => {
    const first = await startServer()
    const config = configFor(first.port)
    expect(await offered(config)).toEqual(['fetch_book'])

    await first.stop()
    const second = await startServer({ port: first.port })
    expect(await call(config)).toMatchObject({ success: true, result: 'ran fetch_book' })
    expect(second.calls).toEqual(['fetch_book'])
  })

  it('reconnects once for several calls that find the session gone together', async () => {
    const first = await startServer()
    const config = configFor(first.port)
    await offered(config)
    await first.stop()
    const second = await startServer({ port: first.port })

    const results = await Promise.all([call(config), call(config), call(config)])
    expect(results.map((r) => r.success)).toEqual([true, true, true])
    expect(second.calls).toHaveLength(3)
    expect(second.sessions).toBe(1)
  })

  it('recovers after a call made while the server was away', async () => {
    const first = await startServer()
    const config = configFor(first.port)
    await offered(config)
    await first.stop()

    const failed = await call(config)
    expect(failed.success).toBe(false)
    expect(failed.error).toContain('Could not reconnect to MCP server library')
    expect(await offered(config)).toEqual([])

    await startServer({ port: first.port })
    passTime(5_000)
    expect(await call(config)).toMatchObject({ success: true })
  })

  it('says so when the restarted server no longer has the tool', async () => {
    const first = await startServer()
    const config = configFor(first.port)
    await offered(config)
    await first.stop()
    await startServer({ port: first.port, tools: ['lend_book'] })

    expect((await call(config)).error).toBe('MCP server library no longer offers the tool fetch_book')
    expect(await offered(config)).toEqual(['lend_book'])
  })

  it('does not repeat a call that broke off midway, and reconnects at the next use', async () => {
    let dropping = true
    const server = await startServer({
      onCall: (_name, drop) => {
        if (!dropping) return
        dropping = false
        drop()
        return new Promise(() => {})
      },
    })
    const config = configFor(server.port, {}, { timeout: 5 })
    await offered(config)

    const broken = await call(config)
    expect(broken.success).toBe(false)
    expect(server.calls).toEqual(['fetch_book'])
    expect(await call(config)).toMatchObject({ success: true })
  })

  it('leaves a lost connection alone when Auto-Reconnect is off', async () => {
    const first = await startServer()
    const config = configFor(first.port, { autoReconnect: false })
    await offered(config)
    await first.stop()
    const second = await startServer({ port: first.port })

    const failed = await call(config)
    expect(failed.success).toBe(false)
    expect(failed.error).toContain('Auto-Reconnect is off')
    passTime(60 * 60_000)
    await offered(config)
    expect(second.sessions).toBe(0)
  })

  it('reconnects a server on the older SSE transport', async () => {
    const first = await startServer({ sse: true })
    const config = configFor(first.port)
    expect(await offered(config)).toEqual(['fetch_book'])
    expect(await call(config)).toMatchObject({ success: true })

    await first.stop()
    const second = await startServer({ sse: true, port: first.port })
    expect(await call(config)).toMatchObject({ success: true, result: 'ran fetch_book' })
    expect(second.calls).toEqual(['fetch_book'])
  })

  it('connects once when two turns use the plugin for the first time together', async () => {
    const server = await startServer()
    const config = configFor(server.port)
    const both = await Promise.all([offered(config), offered(config)])
    expect(both).toEqual([['fetch_book'], ['fetch_book']])
    expect(server.sessions).toBe(1)
  })

  it('runs one setup for first uses made together, and one for a changed setting', async () => {
    const server = await startServer()
    const initialize = jest.spyOn(connectionManager, 'initialize')
    const config = configFor(server.port)
    await Promise.all([offered(config), offered(config), offered(config)])
    expect(initialize).toHaveBeenCalledTimes(1)

    // These wait for the same setup to end, and only one of them starts the next
    const changed = configFor(server.port, { discoveryTimeout: 40 })
    const other = configFor(server.port, { discoveryTimeout: 50 })
    await Promise.all([offered(changed), offered(other), offered(other), offered(other)])
    expect(initialize).toHaveBeenCalledTimes(3)
    expect(server.sessions).toBe(1)
  })

  it('drops the tools when the last server is removed', async () => {
    const server = await startServer()
    await offered(configFor(server.port))
    expect(await offered({ servers: '[]' })).toEqual([])
  })

  it('keeps its connections through a turn whose saved plugin settings could not be read (#1080)', async () => {
    const server = await startServer()
    const config = configFor(server.port)
    const findAllOrThrow = jest.fn(async () => [{ pluginName: 'qtap-plugin-mcp', enabled: true, config }])
    jest.mocked(getRepositories).mockReturnValue({ pluginConfigs: { findAllOrThrow } } as never)
    jest.mocked(createLLMProvider).mockResolvedValue({ supportsWebSearch: false } as never)
    toolRegistry.reset()
    await toolRegistry.initialize([plugin], new Map([[plugin, 'qtap-plugin-mcp']]))
    const turn = async () => {
      const built = await buildTools({
        connectionProfile: {
          id: 'profile-1', provider: 'OLLAMA', modelName: 'some-unknown-9b', baseUrl: 'http://localhost:11434',
          pseudoToolMode: 'native', allowToolUse: true, maxContext: 200000,
        } as never,
        userId: 'user-1',
        disabledTools: ['rng'],
      })
      return built.tools.map((t) => (t as { function: { name: string } }).function.name)
    }
    try {
      expect(await turn()).toContain('fetch_book')

      findAllOrThrow.mockRejectedValueOnce(new Error('database is locked'))
      expect(await turn()).not.toContain('fetch_book')
      expect(connectionManager.getStats()).toMatchObject({ serverCount: 1, toolCount: 1 })

      expect(await turn()).toContain('fetch_book')
      expect(server.sessions).toBe(1)
    } finally {
      toolRegistry.reset()
    }
  })

  it('loses a slow server\'s tools for the first reply, and has them for a later one (#1685)', async () => {
    let list = () => {}
    const held = new Promise<void>((resolve) => (list = resolve))
    let asked = () => {}
    const listAsked = new Promise<void>((resolve) => (asked = resolve))
    const server = await startServer({ onList: () => { asked(); return held } })
    // Two minutes for each step, as the settings allow: the connector itself goes on waiting
    const config = configFor(server.port, { discoveryTimeout: 120 }, { timeout: 120 })
    const { container } = fakeRepositories({
      pluginConfigs: { findAllOrThrow: async () => [{ pluginName: 'qtap-plugin-mcp', enabled: true, config }] as never },
    })
    jest.mocked(getRepositories).mockReturnValue(container)
    jest.mocked(createLLMProvider).mockResolvedValue({ supportsWebSearch: false } as never)
    toolRegistry.reset()
    await toolRegistry.initialize([plugin], new Map([[plugin, 'qtap-plugin-mcp']]))
    const initialize = jest.spyOn(connectionManager, 'initialize')
    const reply = async () => {
      const built = await buildTools({
        connectionProfile: {
          id: 'profile-1', provider: 'OLLAMA', modelName: 'some-unknown-9b', baseUrl: 'http://localhost:11434',
          pseudoToolMode: 'native', allowToolUse: true, maxContext: 200000,
        } as never,
        userId: 'user-1',
      })
      return built.tools.map((t) => (t as { function: { name: string } }).function.name)
    }
    // Only the timers are moved by hand; the sockets are real
    jest.useFakeTimers({
      doNotFake: ['Date', 'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval'],
    })
    try {
      const first = reply()
      await listAsked
      await jest.advanceTimersByTimeAsync(30_000)
      const offeredFirst = await first
      expect(offeredFirst).toContain('rng')
      expect(offeredFirst).not.toContain('fetch_book')

      // The server answers while nobody waits for it
      list()
      while (!connectionManager.hasReadyServers()) await new Promise((resolve) => setImmediate(resolve))
      expect(await reply()).toContain('fetch_book')
      expect(initialize).toHaveBeenCalledTimes(1)
      expect(server.sessions).toBe(1)
    } finally {
      jest.useRealTimers()
      list()
      toolRegistry.reset()
    }
  })

  it('leaves nothing connected when it is disposed during the first connection', async () => {
    const server = await startServer()
    const first = offered(configFor(server.port))
    await new Promise((resolve) => setImmediate(resolve))
    await plugin.dispose?.()
    await first
    expect(connectionManager.getStats()).toMatchObject({ serverCount: 0, toolCount: 0 })
    expect(await offered(configFor(server.port))).toEqual(['fetch_book'])
  })

  describe('timeouts', () => {
    const entry = { name: 'library', displayName: 'Library', authType: 'none' as const, enabled: true, effect: 'read' as const }

    it("ends a slow call after the server's timeout, without repeating it", async () => {
      const server = await startServer({ onCall: () => new Promise(() => {}) })
      const config = configFor(server.port, {}, { timeout: 5 })
      await offered(config)
      const started = realNow()
      const result = await call(config)
      expect(result.success).toBe(false)
      expect(result.error).toContain('timed out')
      expect(realNow() - started).toBeLessThan(20_000)
      expect(server.calls).toHaveLength(1)
    })

    it('ends a connection attempt to a server that accepts and never answers', async () => {
      const silent = http.createServer(() => {})
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
      const { port } = silent.address() as AddressInfo
      const client = new MCPClient({ ...entry, url: `http://127.0.0.1:${port}/mcp`, timeout: 0.2 }, { discoveryTimeoutMs: 200 })
      try {
        await expect(client.reconnect()).rejects.toThrow('No connection within')
        expect(client.getState()).toMatchObject({ status: 'error', reconnectAttempts: 1 })
      } finally {
        silent.closeAllConnections()
        await new Promise((resolve) => silent.close(resolve))
      }
    })

    it('gives tool discovery its own limit', async () => {
      // The list never comes while the test looks, so only the limit can end the wait.
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      const server = await startServer({ onList: () => held })
      const client = new MCPClient({ ...entry, url: `http://127.0.0.1:${server.port}/mcp` }, { discoveryTimeoutMs: 50 })
      try {
        await client.connect()
        await expect(client.discoverTools()).rejects.toThrow('timed out')
        expect(client.getState()).toMatchObject({ status: 'error', reconnectAttempts: 1 })
      } finally {
        release()
      }
    })
  })
})

describe('why a call failed', () => {
  const wrapped = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })

  it.each<[string, unknown, string]>([
    ['a 404', new HttpError(404, 'gone'), 'stale-session'],
    ['a 400 naming the session', new HttpError(400, 'Bad Request: No valid session ID provided'), 'stale-session'],
    ['an uninitialized server', new HttpError(400, 'Bad Request: Server not initialized'), 'stale-session'],
    ['a 404 over SSE', new Error('Error POSTing to endpoint (HTTP 404): Could not find session'), 'stale-session'],
    ['a server error', new HttpError(500, 'session not found in cache'), 'other'],
    ["a tool's own error", new McpError(-32000, 'browser session not found'), 'other'],
    ['a timeout', new McpError(ErrorCode.RequestTimeout, 'Request timed out'), 'other'],
    ['a refused connection', wrapped('ECONNREFUSED'), 'unreachable'],
    [
      'a refusal on both addresses of localhost',
      new TypeError('fetch failed', {
        cause: new AggregateError([Object.assign(new Error('x'), { code: 'ECONNREFUSED' })]),
      }),
      'unreachable',
    ],
    ['a reset', wrapped('ECONNRESET'), 'lost'],
    ['a closed connection', new McpError(ErrorCode.ConnectionClosed, 'Connection closed'), 'lost'],
  ])('%s', (_name, error, expected) => {
    expect(classifyCallFailure(error)).toBe(expected)
  })
})
