/**
 * `quilltap mcp` (spec 4.17 CLI surface, §5.9, §7 Phase 8): the JSON-RPC
 * framing on stdio, every method and the error codes, which catalogue entries
 * become tools with and without --allow-writes, a tool call's result and an
 * error result, arguments as untrusted input, and that nothing but protocol
 * lines reaches stdout.
 *
 * The protocol is driven in-process through `createServer` and `serve`; the
 * stdout check and the start-up refusals spawn the binary against an empty
 * temporary instance (no database is opened). What the tools answer on a real
 * instance, through the SDK's client, is mcp-conformance.integration.test.js.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { PassThrough } = require('stream');

const mcpServer = require('../cli/mcp-server');
const { loadCatalogue } = require('../cli/catalogue');
const { GLOBAL_FLAGS } = require('../cli/args');
const output = require('../cli/output');
const { validate } = require('./helpers/schema-validate');

const BIN = path.join(__dirname, '..', '..', 'bin', 'quilltap.js');
const { entries } = loadCatalogue();

let root;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-mcp-'));
  fs.mkdirSync(path.join(root, 'data'));
});

afterEach(() => {
  jest.restoreAllMocks();
  output.resetCurrent();
  fs.rmSync(root, { recursive: true, force: true });
});

/** The instance, as `quilltap mcp` resolves it at start. */
const resolved = () => ({ root, dataDir: path.join(root, 'data'), instanceName: null, source: 'data-dir-flag', passphrase: '' });

/** A server on the protocol, with every message it sends kept in `sent`. */
function harness({ allowWrites = false, maxPending = undefined } = {}) {
  const sent = [];
  const server = mcpServer.createServer({
    resolved: resolved(),
    allowWrites,
    ...(maxPending ? { maxPending } : {}),
    globals: { dataDir: root, json: true, quiet: true, noInput: true, ...(allowWrites ? {} : { readOnly: true }) },
    send: (m) => sent.push(m),
    version: '9.9.9',
  });
  const send = (msg) => server.handleLine(typeof msg === 'string' ? msg : JSON.stringify(msg));
  /** Send a request and return its answer, once any call has finished. */
  const request = async (id, method, params) => {
    send({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    await server.idle();
    return sent.find((m) => m.id === id);
  };
  const init = () => request('init', 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  const call = async (name, args, id = `call-${name}`) => request(id, 'tools/call', { name, arguments: args });
  return { server, sent, send, request, init, call };
}

/** Swap one handler of a command module for `fn` (restored after the test). */
function standIn(moduleName, handlerName, fn) {
  const { handlers } = require(`../${moduleName}`);
  const original = handlers[handlerName];
  handlers[handlerName] = fn;
  afterEachRestore.push(() => { handlers[handlerName] = original; });
}
const afterEachRestore = [];
afterEach(() => {
  while (afterEachRestore.length) afterEachRestore.pop()();
});

// ---------- framing ----------

describe('framing', () => {
  it('reads one message per line and answers each request with one line on the protocol stream', async () => {
    const input = new PassThrough();
    const written = [];
    const stream = { write: (chunk) => { written.push(String(chunk)); return true; } };
    const diverted = [];
    const divert = { write: (chunk) => { diverted.push(String(chunk)); return true; } };
    const serving = mcpServer.serve({ input, stream, divert, resolved: resolved(), globals: { dataDir: root, json: true, quiet: true, noInput: true, readOnly: true }, version: '9.9.9' });

    // Two messages in one chunk, one split across two chunks, CRLF, a blank line.
    input.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\r\n\n');
    input.write('{"jsonrpc":"2.0",');
    // Anything else written to the claimed stream while serving is diverted.
    stream.write('a stray line\n');
    input.write('"id":3,"method":"ping"}\n');
    input.end('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    await serving;

    expect(written.every((w) => w.endsWith('\n') && w.indexOf('\n') === w.length - 1)).toBe(true);
    const messages = written.map((w) => JSON.parse(w));
    expect(messages.map((m) => m.id)).toEqual([1, 2, 3]);
    expect(messages.every((m) => m.jsonrpc === '2.0')).toBe(true);
    expect(diverted).toEqual(['a stray line\n']);
    // Given back afterwards.
    stream.write('after\n');
    expect(written[written.length - 1]).toBe('after\n');
  });

  it('a line over the limit is answered -32700 with a null id and dropped; serving goes on', async () => {
    const input = new PassThrough();
    const written = [];
    const stream = { write: (chunk) => { written.push(JSON.parse(String(chunk))); return true; } };
    const serving = mcpServer.serve({ input, stream, divert: { write: () => true }, maxLineBytes: 200, resolved: resolved(), globals: { dataDir: root, json: true, quiet: true, noInput: true, readOnly: true }, version: '9.9.9' });
    // Sent in pieces, so the reader never holds more than the limit.
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"');
    for (let i = 0; i < 10; i++) input.write('x'.repeat(100));
    input.write('"}}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
    input.end();
    await serving;
    expect(written).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: expect.stringMatching(/longer than 200 bytes/) } },
      { jsonrpc: '2.0', id: 2, result: {} },
    ]);
    expect(mcpServer.MAX_LINE_BYTES).toBe(8 * 1024 * 1024);
  });

  it('claimForProtocol gives back the stream it took', () => {
    const fake = { lines: [], write(chunk) { this.lines.push(String(chunk)); return true; } };
    const divert = { write: jest.fn(() => true) };
    const channel = output.claimForProtocol(fake, divert);
    channel.send({ a: 1 });
    fake.write('stray');
    expect(divert.write).toHaveBeenCalledWith('stray', undefined, undefined);
    channel.release();
    fake.write('mine');
    expect(fake.lines).toEqual(['{"a":1}\n', 'mine']);
    expect(channel.send({ b: 2 })).toBe(false);
  });
});

// ---------- methods ----------

describe('initialize', () => {
  it.each(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])('answers %s with that version', async (v) => {
    const h = harness();
    const r = await h.request(1, 'initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'c', version: '1' } });
    expect(r).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: v, capabilities: { tools: {} }, serverInfo: { name: 'quilltap', version: '9.9.9' } },
    });
  });

  it('answers a version it does not speak with 2025-11-25', async () => {
    const h = harness();
    expect((await h.request(1, 'initialize', { protocolVersion: '2024-10-07' })).result.protocolVersion).toBe('2025-11-25');
    expect(mcpServer.PROTOCOL_VERSIONS).toEqual(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
  });

  it('needs params.protocolVersion (-32602) and is answered once (-32600)', async () => {
    const h = harness();
    expect((await h.request(1, 'initialize')).error.code).toBe(-32602);
    expect((await h.request(2, 'initialize', { protocolVersion: 7 })).error.code).toBe(-32602);
    await h.init();
    expect((await h.request(3, 'initialize', { protocolVersion: '2025-11-25' })).error.code).toBe(-32600);
  });
});

describe('the other methods', () => {
  it('ping answers {} before and after initialize', async () => {
    const h = harness();
    expect((await h.request(1, 'ping')).result).toEqual({});
    await h.init();
    expect((await h.request(2, 'ping')).result).toEqual({});
  });

  it('tools/list and tools/call before initialize are refused (-32600)', async () => {
    const h = harness();
    expect((await h.request(1, 'tools/list')).error.code).toBe(-32600);
    expect((await h.request(2, 'tools/call', { name: 'status', arguments: {} })).error.code).toBe(-32600);
  });

  it('notifications get no answer, known or not', async () => {
    const h = harness();
    await h.init();
    const before = h.sent.length;
    h.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    h.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
    h.send({ jsonrpc: '2.0', method: 'no/such/notification' });
    // A response from the client (this server sends no requests) is not answered either.
    h.send({ jsonrpc: '2.0', id: 99, result: {} });
    await h.server.idle();
    expect(h.sent.length).toBe(before);
  });

  it('tools/list lists every tool; a cursor is -32602', async () => {
    const h = harness();
    await h.init();
    const r = await h.request(2, 'tools/list');
    expect(r.result.tools.map((t) => t.name)).toEqual(mcpServer.buildTools().map((t) => t.tool.name));
    expect(r.result.nextCursor).toBeUndefined();
    expect((await h.request(3, 'tools/list', { cursor: 'x' })).error.code).toBe(-32602);
  });

  it('anything else is -32601', async () => {
    const h = harness();
    await h.init();
    for (const method of ['resources/list', 'prompts/list', 'logging/setLevel', 'tools/delete']) {
      expect((await h.request(method, method)).error).toEqual({ code: -32601, message: `Method not found: ${method}` });
    }
  });

  it('bad tools/call params are -32602', async () => {
    const h = harness();
    await h.init();
    expect((await h.request(1, 'tools/call')).error.code).toBe(-32602);
    expect((await h.request(2, 'tools/call', { arguments: {} })).error.code).toBe(-32602);
    expect((await h.request(3, 'tools/call', { name: 'no_such_tool', arguments: {} })).error.code).toBe(-32602);
    expect((await h.request(4, 'tools/call', { name: 'status', arguments: ['x'] })).error.code).toBe(-32602);
    expect((await h.request(5, 'tools/call', { name: 'status', arguments: 'x' })).error.code).toBe(-32602);
  });

  it('a line that is not JSON is -32700; a message that is not a request is -32600', async () => {
    const h = harness();
    h.send('{"jsonrpc":"2.0","id":1,');
    h.send('[{"jsonrpc":"2.0","id":2,"method":"ping"}]');
    h.send('"ping"');
    h.send({ jsonrpc: '1.0', id: 3, method: 'ping' });
    h.send({ jsonrpc: '2.0', id: 4 });
    h.send({ jsonrpc: '2.0', id: null, method: 'ping' });
    h.send({ jsonrpc: '2.0', id: { a: 1 }, method: 'ping' });
    expect(h.sent.map((m) => [m.id, m.error.code])).toEqual([
      [null, -32700],
      [null, -32600],
      [null, -32600],
      [3, -32600],
      [4, -32600],
      [null, -32600],
      [null, -32600],
    ]);
  });
});

// ---------- which commands are tools ----------

const NAMESPACES_NEVER = ['start', 'mcp', 'help', 'commands', 'completion', 'dev', 'lock', 'instances', 'plugins'];

/** Why `entry` may never be a tool, or null. */
function neverServed(entry) {
  if (!entry.handler) return 'runs nothing';
  if (entry.hidden) return 'hidden';
  if (entry.effect === 'destructive') return 'destructive';
  if (entry.stream) return 'stream';
  if (entry.interactive || entry.needsInput) return 'interactive';
  if (entry.dynamicEffect) return 'class from its input';
  if (entry.json === false) return 'no JSON';
  if (entry.mcp === false) return 'mcp: false';
  if (NAMESPACES_NEVER.includes(entry.name.split(' ')[0])) return 'namespace';
  return null;
}

const READ_TOOLS = [
  'status', 'doctor',
  'migrations_status', 'migrations_pending', 'maintenance_status', 'file_verify',
  'db_tables', 'db_count', 'db_schema', 'db_find', 'db_messages', 'db_logs', 'db_message', 'db_log', 'db_memories', 'db_backups', 'db_integrity',
  'chats_ls', 'chats_show', 'chats_grep', 'chats_export',
  'characters_ls', 'characters_show', 'characters_status', 'characters_archives',
  'stores_list', 'stores_show', 'stores_files', 'stores_ls', 'stores_tree', 'stores_read', 'stores_find', 'stores_grep',
  'stores_status', 'stores_docker_mounts',
  'memories_ls', 'memories_find', 'memories_grep', 'memories_show', 'memories_tree', 'memories_status', 'memories_validate',
  'settings_get', 'jobs_ls', 'jobs_show', 'profiles_ls',
  'themes_list', 'themes_search', 'themes_registry_list',
];

/**
 * The write tools served under --allow-writes, by hand: a new write entry in
 * the catalogue is not served until it is added here on purpose.
 */
const WRITE_TOOLS = [
  'characters_archive', 'characters_rehydrate',
  'stores_scan', 'stores_reindex', 'stores_embed', 'stores_write', 'stores_mkdir', 'stores_move',
  'stores_copy', 'stores_link', 'stores_mvdir',
  'memories_keystone',
];

/**
 * Inputs that name a host file or folder: every argument or flag whose
 * completion hint is 'file' or 'dir', plus these, which carry no such hint
 * (none today; a new one goes here).
 */
const HOST_PATH_INPUTS_WITHOUT_HINT = [];
const isHostPath = (entry, spec) => spec.complete === 'file' || spec.complete === 'dir' ||
  HOST_PATH_INPUTS_WITHOUT_HINT.includes(`${entry.name} ${spec.name}`);

describe.each([
  ['without --allow-writes', false],
  ['with --allow-writes', true],
])('tools %s', (_label, allowWrites) => {
  const records = mcpServer.buildTools({ allowWrites });
  const served = new Set(records.map((r) => r.entry.name));

  it('serves exactly the eligible entries of the whole catalogue', () => {
    const expected = entries
      .filter((e) => !neverServed(e))
      .filter((e) => e.effect === 'read' || (allowWrites && e.effect === 'write'))
      .map((e) => e.name);
    expect([...served]).toEqual(expected);
  });

  it.each(entries.filter((e) => neverServed(e)).map((e) => [e.name, neverServed(e)]))('never %s (%s)', (name) => {
    expect(served.has(name)).toBe(false);
  });

  it('serves no destructive, stream, interactive, hidden or excluded-namespace entry', () => {
    for (const { entry } of records) {
      expect({ name: entry.name, why: neverServed(entry) }).toEqual({ name: entry.name, why: null });
      expect(entry.effect).toBe(allowWrites ? entry.effect : 'read');
      expect(entry.effect).not.toBe('destructive');
    }
  });

  it('serves exactly the hand-listed write tools', () => {
    const writes = records.filter((r) => r.entry.effect === 'write').map((r) => r.tool.name);
    expect(writes).toEqual(allowWrites ? WRITE_TOOLS : []);
  });

  it('lists these tools, by name', () => {
    expect(records.map((r) => r.tool.name)).toEqual(
      allowWrites ? expect.arrayContaining([...READ_TOOLS, ...WRITE_TOOLS]) : READ_TOOLS,
    );
    expect(records).toHaveLength(allowWrites ? READ_TOOLS.length + WRITE_TOOLS.length : READ_TOOLS.length);
  });

  it('no tool takes a host file or folder path', () => {
    for (const { entry, tool } of records) {
      const keys = Object.keys(tool.inputSchema.properties);
      const paths = [...(entry.args || []), ...(entry.flags || [])].filter((spec) => isHostPath(entry, spec)).map((spec) => spec.name);
      expect({ tool: tool.name, paths: keys.filter((k) => paths.includes(k)) }).toEqual({ tool: tool.name, paths: [] });
    }
  });

  it('serves nothing in instances or plugins, and no theme write', () => {
    for (const { entry } of records) {
      const ns = entry.name.split(' ')[0];
      expect(['instances', 'plugins']).not.toContain(ns);
      if (ns === 'themes') expect(entry.effect).toBe('read');
    }
  });

  it('names a tool by its command path with _ for spaces and hyphens; names are unique', () => {
    for (const { entry, tool } of records) {
      expect(tool.name).toBe(entry.name.replace(/[ -]/g, '_'));
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
    }
    expect(new Set(records.map((r) => r.tool.name)).size).toBe(records.length);
  });

  it('input schemas: arguments and the command\'s own flags, never a global or hidden flag, no completion hint', () => {
    const globals = new Set(GLOBAL_FLAGS.map((f) => f.name));
    for (const { entry, tool } of records) {
      const s = tool.inputSchema;
      expect(s.type).toBe('object');
      expect(s.additionalProperties).toBe(false);
      const keys = Object.keys(s.properties);
      expect(keys.filter((k) => globals.has(k))).toEqual([]);
      const hidden = (entry.flags || []).filter((f) => f.hidden).map((f) => f.name);
      expect(keys.filter((k) => hidden.includes(k))).toEqual([]);
      // Plain JSON Schema: no completion hint (`complete`), no parser key.
      for (const prop of Object.values(s.properties)) {
        expect(Object.keys(prop).filter((k) => !['type', 'description', 'minimum', 'maximum', 'enum', 'items'].includes(k))).toEqual([]);
      }
      // Required arguments are required; every key is an argument or a flag of the entry.
      expect(s.required || []).toEqual([...(entry.args || []), ...(entry.flags || [])].filter((spec) => spec.required).map((spec) => spec.name));
      const known = new Set([...(entry.args || []).map((a) => a.name), ...(entry.flags || []).map((f) => f.name)]);
      expect(keys.filter((k) => !known.has(k))).toEqual([]);
      if (entry.list) expect(keys).toEqual(expect.arrayContaining(['limit', 'offset', 'all']));
      // Nothing that raises the command past what is served.
      for (const [key, cls] of Object.entries(entry.raises || {})) {
        const name = key.replace(/^<|>$/g, '');
        if (cls === 'destructive' || (cls === 'write' && !allowWrites)) expect(keys).not.toContain(name);
      }
      if (!allowWrites) {
        expect(keys).not.toContain('write');
        expect(keys).not.toContain('dry-run');
      }
    }
  });

  it('an input that takes a number is a number in the schema, not a string', () => {
    // The catalogue's placeholder says what a flag takes: n, 0..1, ms, tokens.
    for (const { entry, tool } of records) {
      for (const flag of entry.flags || []) {
        const prop = tool.inputSchema.properties[flag.name];
        if (!prop || !/^(n|ms|tokens|0\.\.1)$/.test(flag.value || '')) continue;
        expect({ tool: tool.name, flag: flag.name, type: prop.type })
          .toEqual({ tool: tool.name, flag: flag.name, type: expect.stringMatching(/^(integer|number)$/) });
      }
    }
  });

  it('output schemas: a closed object names every property it requires', () => {
    // Strict validators refuse a value that is required but not among the
    // properties, when additionalProperties is false.
    const problems = [];
    const walk = (node, at) => {
      if (!node || typeof node !== 'object') return;
      if (node.additionalProperties === false) {
        for (const key of node.required || []) {
          if (!(key in (node.properties || {}))) problems.push(`${at}: "${key}"`);
        }
      }
      for (const [key, inner] of Object.entries(node)) walk(inner, `${at}.${key}`);
    };
    for (const { tool } of records) walk(tool.outputSchema, tool.name);
    expect(problems).toEqual([]);
  });

  it('output schemas: the envelope, success or failure, around the entry\'s schema; annotations as specified', () => {
    for (const { entry, tool } of records) {
      expect(tool.outputSchema.type).toBe('object');
      expect(tool.outputSchema.anyOf).toHaveLength(2);
      expect(tool.outputSchema.anyOf[0].properties.data).toBeTruthy();
      expect(tool.annotations.destructiveHint).toBe(false);
      expect(tool.annotations.openWorldHint).toBe(false);
      expect(tool.annotations.readOnlyHint).toBe(entry.effect === 'read' && !Object.keys(tool.inputSchema.properties)
        .some((k) => (entry.raises || {})[k] !== undefined || (entry.raises || {})[`<${k}>`] !== undefined));
    }
  });
});

it('the inputs left out: host paths in every mode, raising inputs past the served class', () => {
  const props = (allowWrites, name) => Object.keys(mcpServer.buildTools({ allowWrites }).find((r) => r.tool.name === name).tool.inputSchema.properties);
  for (const allowWrites of [false, true]) {
    // chats export stays a read that returns the transcript.
    expect(props(allowWrites, 'chats_export')).toEqual(['chat', 'format', 'staff', 'all-rows', 'all-swipes']);
  }
  expect(props(true, 'stores_write')).toEqual(['store', 'path', 'content', 'base64', 'write', 'dry-run']);
  expect(props(true, 'stores_docker_mounts')).toEqual([]);
  expect(props(true, 'file_verify')).toEqual(['all']);
  expect(props(true, 'stores_copy')).not.toContain('force');
  expect(props(true, 'memories_validate')).toEqual(expect.arrayContaining(['repair', 'write', 'dry-run']));
  expect(props(false, 'memories_validate')).toEqual(['character', 'list']);
});

// ---------- calls ----------

describe('a tool call', () => {
  it('answers with the envelope as text and as structuredContent, matching the tool\'s output schema', async () => {
    const h = harness();
    await h.init();
    const r = await h.call('status', {});
    expect(r.result.isError).toBe(false);
    expect(r.result.content).toHaveLength(1);
    expect(r.result.content[0].type).toBe('text');
    expect(JSON.parse(r.result.content[0].text)).toEqual(r.result.structuredContent);
    const env = r.result.structuredContent;
    expect(env).toEqual(expect.objectContaining({ ok: true, command: 'status', instance: { name: null, source: 'data-dir-flag' } }));
    expect(env.data.instance.dataDir).toBe(root);
    const tool = mcpServer.buildTools().find((t) => t.tool.name === 'status').tool;
    expect(validate(tool.outputSchema, env)).toEqual([]);
  });

  it('a failure is an error result (isError) with the error envelope, which also matches the output schema', async () => {
    const h = harness();
    await h.init();
    const r = await h.call('chats_show', { chat: 'Sunday' });
    expect(r.result.isError).toBe(true);
    const env = r.result.structuredContent;
    expect(env).toEqual(expect.objectContaining({ ok: false, command: 'chats show', error: expect.objectContaining({ code: 'NOT_FOUND' }) }));
    const tool = mcpServer.buildTools().find((t) => t.tool.name === 'chats_show').tool;
    expect(validate(tool.outputSchema, env)).toEqual([]);
  });

  it('a handler that throws anything becomes an error result, and the server keeps serving', async () => {
    standIn('status-commands', 'status', () => { throw new TypeError('boom'); });
    standIn('status-commands', 'doctor', async () => { throw 'a string'; });
    const h = harness();
    await h.init();
    const r = await h.call('status', {});
    expect(r.result.isError).toBe(true);
    expect(r.result.structuredContent.error).toEqual({ code: 'ERROR', message: 'boom' });
    expect((await h.call('doctor', {})).result.structuredContent.error).toEqual({ code: 'ERROR', message: 'a string' });
    expect((await h.request('after', 'ping')).result).toEqual({});
  });

  it('runs with the globals pinned and the instance resolved once', async () => {
    const seen = [];
    standIn('status-commands', 'status', async (input, ctx) => {
      seen.push({ globals: input.globals, json: ctx.out.json, quiet: ctx.out.quiet, noInput: ctx.out.noInput, instance: ctx.instance() });
      return {};
    });
    const h = harness();
    await h.init();
    await h.call('status', {});
    expect(seen).toEqual([{
      globals: { dataDir: root, json: true, quiet: true, noInput: true, readOnly: true },
      json: true,
      quiet: true,
      noInput: true,
      instance: resolved(),
    }]);
  });

  it('runs one call at a time, in the order they came', async () => {
    const order = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    standIn('status-commands', 'status', async () => { order.push('status start'); await gate; order.push('status end'); return {}; });
    standIn('status-commands', 'doctor', async () => { order.push('doctor'); return { checks: [] }; });
    const h = harness();
    await h.init();
    h.send({ jsonrpc: '2.0', id: 'a', method: 'tools/call', params: { name: 'status', arguments: {} } });
    h.send({ jsonrpc: '2.0', id: 'b', method: 'tools/call', params: { name: 'doctor', arguments: {} } });
    // Other methods are answered meanwhile.
    h.send({ jsonrpc: '2.0', id: 'p', method: 'ping' });
    await new Promise((r) => setImmediate(r));
    expect(order).toEqual(['status start']);
    expect(h.sent.map((m) => m.id)).toEqual(['init', 'p']);
    release();
    await h.server.idle();
    expect(order).toEqual(['status start', 'status end', 'doctor']);
    expect(h.sent.map((m) => m.id)).toEqual(['init', 'p', 'a', 'b']);
  });

  it('more waiting calls than the limit: the new request is -32000 (server busy)', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    standIn('status-commands', 'status', async () => { await gate; return {}; });
    const h = harness({ maxPending: 2 });
    await h.init();
    for (const id of ['a', 'b', 'c']) h.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'status', arguments: {} } });
    expect(h.sent.find((m) => m.id === 'c').error.code).toBe(-32000);
    release();
    await h.server.idle();
    expect(h.sent.filter((m) => m.result).map((m) => m.id)).toEqual(['init', 'a', 'b']);
    expect(mcpServer.MAX_PENDING_CALLS).toBe(64);
  });

  it('nothing in a call can read stdin, which is the protocol', async () => {
    standIn('status-commands', 'status', async () => {
      require('../cli/input').requireStdin('The content');
      return {};
    });
    const h = harness();
    await h.init();
    const r = await h.call('status', {});
    expect(r.result.structuredContent.error.code).toBe('INPUT_REQUIRED');
  });
});

describe('arguments are untrusted input to the CLI\'s own parser', () => {
  it('an argument the tool does not take is refused as an unknown flag', async () => {
    const h = harness();
    await h.init();
    for (const args of [{ bogus: 1 }, { instance: 'Novel' }, { 'data-dir': '/' }, { 'read-only': false }, { help: true }]) {
      const r = await h.call('chats_grep', { phrase: 'brass', ...args }, JSON.stringify(args));
      expect(r.result.structuredContent.error.code).toBe('UNKNOWN_FLAG');
    }
  });

  it('a value of the wrong type, or out of range, is BAD_VALUE', async () => {
    const h = harness();
    await h.init();
    const cases = [
      [{ phrase: 7 }, 'BAD_VALUE'],
      [{ phrase: 'x', staff: 'yes' }, 'BAD_VALUE'],
      [{ phrase: 'x', limit: '5' }, 'BAD_VALUE'],
      [{ phrase: 'x', limit: 2.5 }, 'BAD_VALUE'],
      [{ phrase: 'x', limit: -1 }, 'BAD_VALUE'],
      [{ phrase: 'x', since: 'the day before' }, 'BAD_VALUE'],
    ];
    for (const [args, code] of cases) {
      const r = await h.call('chats_grep', args, JSON.stringify(args));
      expect({ args, code: r.result.structuredContent.error.code }).toEqual({ args, code });
    }
  });

  it('a positional value that looks like a flag or a command word stays a value', async () => {
    const seen = [];
    standIn('chats-commands', 'grep', async (input) => { seen.push(input.args); return []; });
    const h = harness();
    await h.init();
    for (const phrase of ['--help', '-h', '--instance', 'Novel', '--', 'grep']) {
      const r = await h.call('chats_grep', { phrase }, phrase);
      expect(r.result.isError).toBe(false);
    }
    expect(seen).toEqual([['--help'], ['-h'], ['--instance'], ['Novel'], ['--'], ['grep']]);
  });

  it('a flag value that looks like a flag stays the value', async () => {
    const seen = [];
    standIn('chats-commands', 'grep', async (input) => { seen.push(input.flags); return []; });
    const h = harness();
    await h.init();
    await h.call('chats_grep', { phrase: 'x', character: '--all-rows', staff: false });
    expect(seen).toEqual([{ character: '--all-rows' }]);
  });

  it('a later positional without the one before it is MISSING_ARGUMENT', async () => {
    const h = harness();
    await h.init();
    const r = await h.call('stores_ls', { path: 'a/b' });
    expect(r.result.structuredContent.error.code).toBe('MISSING_ARGUMENT');
  });

  it('read-only: a write tool is not listed, so calling it is -32602', async () => {
    const h = harness();
    await h.init();
    expect((await h.request(1, 'tools/call', { name: 'stores_mkdir', arguments: { store: 'Notes', path: 'a' } })).error.code).toBe(-32602);
  });

  it('whatever the arguments, nothing past the served class runs (READ_ONLY)', async () => {
    // A record forged to send a flag the tool leaves out; `listed` also puts it in the listed schema.
    const forge = (allowWrites, toolNameWanted, flagName, { listed = false } = {}) => {
      const record = mcpServer.buildTools({ allowWrites }).find((r) => r.tool.name === toolNameWanted);
      const flag = record.entry.flags.find((f) => f.name === flagName);
      const tool = listed
        ? { ...record.tool, inputSchema: { ...record.tool.inputSchema, properties: { ...record.tool.inputSchema.properties, [flagName]: {} } } }
        : record.tool;
      return { ...record, tool, flags: [...record.flags, flag], keys: new Set([...record.keys, flagName]) };
    };
    const state = (allowWrites) => ({ resolved: resolved(), allowWrites, globals: { dataDir: root, json: true, quiet: true, noInput: true }, catalogue: loadCatalogue() });
    // An input the listed schema leaves out is refused, never run.
    const sent = await mcpServer.runCall(forge(true, 'chats_export', 'out'), { chat: 'x', out: path.join(root, 'x.md') }, state(true));
    expect(sent.error.code).toBe('UNKNOWN_FLAG');
    expect(sent.error.message).toMatch(/"out"/);
    expect(fs.existsSync(path.join(root, 'x.md'))).toBe(false);
    // And past the served class, even if listed.
    const forced = await mcpServer.runCall(forge(true, 'stores_write', 'force', { listed: true }), { store: 'Notes', path: 'a.md', content: 'x', force: true }, state(true));
    expect(forced.error.code).toBe('READ_ONLY');
    expect(forced.error.message).toMatch(/never runs a command that removes or overwrites data/);
    const out = await mcpServer.runCall(forge(false, 'chats_export', 'out', { listed: true }), { chat: 'x', out: path.join(root, 'x.md') }, state(false));
    expect(out.error.code).toBe('READ_ONLY');
    expect(fs.existsSync(path.join(root, 'x.md'))).toBe(false);
  });
});

describe('old spellings', () => {
  it('a flag spelling of 4.16 is not an input of the tool', async () => {
    const h = harness();
    await h.init();
    for (const args of [{ 'llm-logs': true }, { 'mount-points': true }]) {
      const r = await h.call('db_tables', args, JSON.stringify(args));
      expect(r.result.structuredContent.error.code).toBe('UNKNOWN_FLAG');
    }
  });
});

// ---------- no caller-named host path is opened ----------

const PROBE = 'qtap-mcp-probe';
const PROBES = [`qtap://Probe/${PROBE}.txt`, `/${PROBE}/abs.txt`, `~/${PROBE}.txt`, `../${PROBE}.txt`];

/** Watch the fs doors for any path naming the probe; returns the list of hits. */
function watchHostPaths() {
  const hits = [];
  const fsp = fs.promises;
  const spyOn = (obj, name) => {
    const real = obj[name];
    jest.spyOn(obj, name).mockImplementation(function spied(p, ...rest) {
      if (String(p).includes(PROBE)) hits.push(`${name}(${p})`);
      return real.call(this, p, ...rest);
    });
  };
  for (const name of ['readFileSync', 'createReadStream', 'existsSync', 'statSync', 'lstatSync', 'openSync', 'accessSync', 'readdirSync', 'realpathSync']) spyOn(fs, name);
  for (const name of ['readFile', 'stat', 'open', 'access', 'readdir']) spyOn(fsp, name);
  return hits;
}

describe('a served tool never opens a host path a caller names', () => {
  const records = mcpServer.buildTools({ allowWrites: true });
  const cases = [];
  for (const record of records) {
    const positional = (record.entry.args || []).filter((a) => record.keys.has(a.name));
    positional.forEach((arg, slot) => {
      for (const probe of PROBES) cases.push([record.tool.name, arg.name, probe, record, positional, slot]);
    });
  }

  it.each(cases)('%s %s = %s', async (_tool, _arg, probe, record, positional, slot) => {
    const hits = watchHostPaths();
    const h = harness({ allowWrites: true });
    await h.init();
    const args = {};
    positional.forEach((a, i) => {
      if (i <= slot || a.required) args[a.name] = a.variadic ? [i === slot ? probe : 'x'] : (i === slot ? probe : 'x');
    });
    await h.call(record.tool.name, args);
    expect(hits).toEqual([]);
  });

  it('stores_write with a qtap:// store and a host path in the path slot is refused before any file is looked at', async () => {
    const hits = watchHostPaths();
    const h = harness({ allowWrites: true });
    await h.init();
    const r = await h.call('stores_write', { store: 'qtap://Notes/a.md', path: `/${PROBE}/abs.txt` });
    expect(r.result.isError).toBe(true);
    expect(r.result.structuredContent.error.code).toBe('INPUT_REQUIRED');
    expect(hits).toEqual([]);
  });

  it('stores_write with a qtap:// path is refused (BAD_VALUE)', async () => {
    const hits = watchHostPaths();
    const h = harness({ allowWrites: true });
    await h.init();
    const r = await h.call('stores_write', { store: 'Notes', path: 'qtap://Notes/a.md' });
    expect(r.result.structuredContent.error.code).toBe('BAD_VALUE');
    expect(hits).toEqual([]);
  });
});

describe('qtap:// expansion never yields more positionals than the verb takes', () => {
  const { expandAddresses, ADDRESS_SHAPES } = require('../docs-commands');
  const served = mcpServer.buildTools({ allowWrites: true }).filter((r) => r.entry.name.startsWith('stores '));

  it.each(served.filter((r) => ADDRESS_SHAPES[r.entry.name.split(' ')[1]]).map((r) => [r.tool.name, r]))('%s', (_name, record) => {
    const shape = ADDRESS_SHAPES[record.entry.name.split(' ')[1]];
    const offered = (record.entry.args || []).filter((a) => record.keys.has(a.name)).length;
    output.setCurrent(output.createOutput({ json: true, quiet: true, noInput: true, stdinReserved: true }));
    // Every slot the tool offers, each in turn a qtap:// address.
    for (let slot = 0; slot < offered; slot++) {
      const args = Array.from({ length: offered }, (_, i) => (i === slot ? 'qtap://Notes/a.md' : 'x'));
      let result = null;
      try {
        result = expandAddresses(args, shape);
      } catch (err) {
        expect(['BAD_VALUE', 'UNEXPECTED_ARGUMENT', 'INPUT_REQUIRED']).toContain(err.code);
        continue;
      }
      expect(result.length).toBeLessThanOrEqual(shape.addresses * 2 + shape.trailing);
      // A host-file slot is never filled under quilltap mcp.
      if (shape.hostFile) expect(result.length).toBeLessThanOrEqual(shape.addresses * 2);
    }
  });
});

describe('--allow-writes: a guarded write still needs write: true', () => {
  const guardedStandIn = () => {
    const applied = [];
    standIn('memories-commands', 'validate', async (input, ctx) => {
      if (!input.flags.repair) return { problems: [] };
      const preview = { wouldRepair: 2 };
      if (!(await ctx.confirmWrite(preview))) return ctx.dryRun(preview);
      applied.push('repair');
      return { repaired: 2 };
    });
    return applied;
  };

  it('without write: WRITE_REQUIRED, the preview in error.details, nothing applied', async () => {
    const applied = guardedStandIn();
    const h = harness({ allowWrites: true });
    await h.init();
    const r = await h.call('memories_validate', { repair: true });
    expect(r.result.isError).toBe(true);
    expect(r.result.structuredContent.error).toEqual(expect.objectContaining({ code: 'WRITE_REQUIRED', details: { wouldRepair: 2 } }));
    expect(applied).toEqual([]);
  });

  it('dry-run: the preview is the result; write: it applies', async () => {
    const applied = guardedStandIn();
    const h = harness({ allowWrites: true });
    await h.init();
    expect((await h.call('memories_validate', { repair: true, 'dry-run': true }, 'd')).result.structuredContent.data).toEqual({ wouldRepair: 2, dryRun: true });
    expect(applied).toEqual([]);
    expect((await h.call('memories_validate', { repair: true, write: true }, 'w')).result.structuredContent.data).toEqual({ repaired: 2 });
    expect(applied).toEqual(['repair']);
    expect((await h.call('memories_validate', { repair: true, write: true, 'dry-run': true }, 'both')).result.structuredContent.error.code).toBe('FLAG_CONFLICT');
  });

  it('stores_write takes its content inline (never stdin, never a host file)', async () => {
    const h = harness({ allowWrites: true });
    await h.init();
    // The empty instance has no store to write to: the content was taken, the store was looked for.
    const r = await h.call('stores_write', { store: 'Notes', path: 'a.md', content: 'Wind the chronometer.' });
    expect(r.result.structuredContent.error.code).toBe('NOT_FOUND');
    expect((await h.call('stores_write', { store: 'Notes', path: 'a.md', file: '/etc/hosts' }, 'file')).result.structuredContent.error.code).toBe('UNKNOWN_FLAG');
  });

  it('read-only, the same line is not even offered: repair is not an argument', async () => {
    guardedStandIn();
    const h = harness();
    await h.init();
    expect((await h.call('memories_validate', { repair: true })).result.structuredContent.error.code).toBe('UNKNOWN_FLAG');
  });
});

// ---------- the binary ----------

function runMcp(argv, lines, { env = {} } = {}) {
  return spawnSync(process.execPath, [BIN, 'mcp', ...argv], {
    input: lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n',
    encoding: 'utf8',
    env: { ...process.env, HOME: root, USERPROFILE: root, APPDATA: root, NO_COLOR: '1', QUILLTAP_DB_PASSPHRASE: '', ...env },
    timeout: 20000,
  });
}

const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };

describe('quilltap mcp', () => {
  it('writes nothing but protocol lines to stdout, notes to stderr, and exits 0 when stdin closes', () => {
    const r = runMcp(['--data-dir', root], [
      INIT,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      'this is not json',
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'chats_show', arguments: { chat: 'Sunday' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'doctor', arguments: {} } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'stores_read', arguments: { store: 'Notes', path: 'today.md' } } },
    ]);
    expect(r.status).toBe(0);
    const lines = r.stdout.split('\n');
    expect(lines.pop()).toBe('');
    const messages = lines.map((l) => JSON.parse(l));
    expect(messages.every((m) => m.jsonrpc === '2.0' && 'id' in m && ('result' in m || 'error' in m))).toBe(true);
    expect(messages.map((m) => m.id).sort((a, b) => (a === null ? -1 : b === null ? 1 : a - b))).toEqual([null, 1, 2, 3, 4, 5, 6]);
    expect(r.stderr).toMatch(/quilltap mcp: serving .*, read-only, \d+ tools, on stdio\./);
  });

  it('will not start without an explicit instance (exit 2), and says why on stderr', () => {
    const r = runMcp([], [INIT], { env: { QUILLTAP_DATA_DIR: root } });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/--instance <name> or --data-dir <path>/);
  });

  it('refuses --allow-writes under --read-only or QUILLTAP_READONLY', () => {
    expect(runMcp(['--data-dir', root, '--allow-writes', '--read-only'], [INIT]).status).toBe(2);
    const r = runMcp(['--data-dir', root, '--allow-writes'], [INIT], { env: { QUILLTAP_READONLY: '1' } });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
  });

  it('has no --json form', () => {
    expect(runMcp(['--data-dir', root, '--json'], []).status).toBe(2);
  });

  describe('an instance with a passphrase', () => {
    beforeEach(() => {
      const dbkey = require('../dbkey');
      dbkey.writeDbKeyFile(path.join(root, 'data'), dbkey.encryptDbKey('a'.repeat(64), 'brass key'));
    });

    it('refuses to start without the passphrase, asking nothing (exit 2, INPUT_REQUIRED)', () => {
      const r = runMcp(['--data-dir', root], [INIT]);
      expect(r.status).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/passphrase/i);
    });

    it('starts with --passphrase or QUILLTAP_DB_PASSPHRASE', () => {
      for (const [argv, env] of [[['--passphrase', 'brass key'], {}], [[], { QUILLTAP_DB_PASSPHRASE: 'brass key' }]]) {
        const r = runMcp(['--data-dir', root, ...argv], [INIT], { env });
        expect(r.status).toBe(0);
        expect(JSON.parse(r.stdout.trim()).result.serverInfo.name).toBe('quilltap');
      }
    });

    it('starts with --passphrase-file, and only --passphrase warns on stderr', () => {
      const file = path.join(root, 'passphrase.txt');
      fs.writeFileSync(file, 'brass key\n');
      try {
        const r = runMcp(['--data-dir', root, '--passphrase-file', file], [INIT]);
        expect(r.status).toBe(0);
        expect(JSON.parse(r.stdout.trim()).result.serverInfo.name).toBe('quilltap');
        expect(r.stderr).not.toMatch(/--passphrase-file <path> or set/);
        const flag = runMcp(['--data-dir', root, '--passphrase', 'brass key'], [INIT]);
        expect(flag.stderr).toMatch(/^Warning: .*shell history/m);
        expect(flag.stderr).not.toContain('brass key');
      } finally {
        fs.rmSync(file, { force: true });
      }
    });

    it('a wrong passphrase stops it at start', () => {
      const r = runMcp(['--data-dir', root, '--passphrase', 'tin key'], [INIT]);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toBe('');
    });
  });
});
