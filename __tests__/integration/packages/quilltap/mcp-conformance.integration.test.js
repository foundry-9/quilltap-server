/**
 * `quilltap mcp` against the MCP SDK's own client (spec 4.17 CLI surface,
 * §5.9, §7 Phase 8): the SDK's `Client` and `StdioClientTransport` start the
 * binary with --data-dir on an instance built on the real driver
 * (__tests__/helpers/cli-chats-fixture.js), connect, list the tools and call
 * them. The SDK checks every message against the protocol's schemas and each
 * call's structuredContent against the tool's outputSchema; the CLI's own
 * schema validator checks it again here. The SDK is a root devDependency, for
 * this test only: the CLI has no MCP runtime dependency.
 */

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { LATEST_PROTOCOL_VERSION } = require('@modelcontextprotocol/sdk/types.js');

const path = require('path');
const { BIN, QUILLTAP_PKG } = require('../../../helpers/cli-fixture-instance');
const { buildChatsFixture, IDS } = require('../../../helpers/cli-chats-fixture');

const { validate } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'schema-validate'));

let fixture;

beforeAll(() => {
  fixture = buildChatsFixture();
});
afterAll(() => fixture.cleanup());

/** A connected SDK client on `quilltap mcp -d <fixture> ...extra`, and its stderr. */
async function connect(extra = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp', '-d', fixture.root, ...extra],
    env: { ...process.env, HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, NO_COLOR: '1' },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const client = new Client({ name: 'quilltap-conformance-test', version: '1.0.0' });
  await client.connect(transport);
  return { client, stderr: () => stderr };
}

describe('read-only (no --allow-writes)', () => {
  let client;
  let tools;
  let stderr;

  beforeAll(async () => {
    ({ client, stderr } = await connect());
    tools = (await client.listTools()).tools;
  });
  afterAll(async () => {
    await client.close();
  });

  const tool = (name) => tools.find((t) => t.name === name);

  /** Call a tool; check its structuredContent against its outputSchema. */
  async function call(name, args) {
    const r = await client.callTool({ name, arguments: args });
    expect(validate(tool(name).outputSchema, r.structuredContent)).toEqual([]);
    expect(JSON.parse(r.content[0].text)).toEqual(r.structuredContent);
    return r;
  }

  it('connects: the newest protocol version, the tools capability, the server named quilltap', () => {
    expect(client.getServerVersion()).toEqual({ name: 'quilltap', version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
    expect(client.getServerCapabilities()).toEqual({ tools: {} });
    expect(LATEST_PROTOCOL_VERSION).toBe('2025-11-25');
    expect(stderr()).toMatch(/quilltap mcp: serving .*, read-only, \d+ tools, on stdio\./);
  });

  it('lists the read tools only, each with an object input and output schema', async () => {
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['chats_grep', 'chats_show', 'characters_show', 'memories_ls', 'settings_get', 'jobs_ls']));
    for (const forbidden of ['stores_delete', 'db_sql', 'db_optimize', 'maintenance_run', 'lock_override', 'stores_mkdir', 'logs', 'start', 'mcp', 'plugins_validate']) {
      expect(names).not.toContain(forbidden);
    }
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.outputSchema.type).toBe('object');
      expect(t.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    }
  });

  it('chats_grep finds a phrase, with the page', async () => {
    const r = await call('chats_grep', { phrase: 'chronometer' });
    expect(r.isError).toBeFalsy();
    const env = r.structuredContent;
    expect(env).toEqual(expect.objectContaining({ ok: true, command: 'chats grep', instance: { name: null, source: 'data-dir-flag' } }));
    expect(env.data.map((hit) => hit.chat.id)).toContain(IDS.watch);
    expect(env.page).toEqual(expect.objectContaining({ limit: 50, offset: 0, more: false }));
  });

  it('chats_grep --by-chat and --limit through the tool\'s arguments', async () => {
    const r = await call('chats_grep', { phrase: 'chronometer', 'by-chat': true, limit: 1 });
    expect(r.structuredContent.data).toEqual([expect.objectContaining({ chat: { id: IDS.watch, title: 'Lighthouse Watch' } })]);
    expect(r.structuredContent.page.limit).toBe(1);
  });

  it('characters_show answers one character', async () => {
    const r = await call('characters_show', { character: 'Tobias' });
    expect(r.structuredContent.data).toEqual(expect.objectContaining({ id: IDS.tobias, name: 'Tobias Nettlefold' }));
  });

  it('chats_show gives the card and the newest messages', async () => {
    const r = await call('chats_show', { chat: 'Lighthouse', limit: 2 });
    expect(r.structuredContent.data.chat.id).toBe(IDS.watch);
    expect(r.structuredContent.data.messages).toHaveLength(2);
  });

  it('settings_get answers every setting, and one by key, whatever its value is', async () => {
    const all = await call('settings_get', {});
    expect(all.isError).toBeFalsy();
    expect(all.structuredContent.data.length).toBeGreaterThan(1);
    const one = await call('settings_get', { key: 'dataRetention' });
    expect(one.structuredContent.data.value).toEqual({ staleChatDays: 45 });
  });

  it('a tool that fails without an input lists it as required', async () => {
    // Every tool that lists no required input is called bare, but file_verify,
    // which may download. db_logs needs one of four, which its description says
    // (a top-level anyOf in an input schema is refused by some model APIs).
    const undeclared = [];
    for (const t of tools) {
      if ((t.inputSchema.required || []).length || t.name === 'file_verify') continue;
      const r = await call(t.name, {});
      if (r.isError && r.structuredContent.error.code === 'MISSING_ARGUMENT') undeclared.push(t.name);
    }
    expect(undeclared).toEqual(['db_logs']);
    expect(tool('db_logs').description).toMatch(/Needs one of chat, message, character or tail/);
    expect(tool('db_find').inputSchema.required).toEqual(['kind']);
    expect(tool('db_messages').inputSchema.required).toEqual(['chat']);
    expect(tool('db_memories').inputSchema.required).toEqual(['character']);
    expect(tool('themes_search').inputSchema.required).toEqual(['query']);
  });

  it('counts are numbers: db_messages last, memories_ls min-importance, db_logs tail 0', async () => {
    const messages = await call('db_messages', { chat: IDS.watch, last: 1 });
    expect(messages.structuredContent.data.messages).toHaveLength(1);
    expect((await call('memories_ls', { 'min-importance': 0.5 })).isError).toBeFalsy();
    const none = await call('db_logs', { tail: 0 });
    expect(none.isError).toBeFalsy();
    expect(none.structuredContent.data).toEqual([]);
    const text = await call('db_messages', { chat: IDS.watch, last: '1' });
    expect(text.structuredContent.error.code).toBe('BAD_VALUE');
  });

  it('a failure is an error result whose content still matches the output schema', async () => {
    const r = await call('characters_show', { character: 'Nobody At All' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.code).toBe('NOT_FOUND');
  });

  it('an argument the tool does not take is refused, and the server keeps serving', async () => {
    const r = await call('chats_grep', { phrase: 'chronometer', 'all-rows': true, instance: 'Novel' });
    expect(r.structuredContent.error.code).toBe('UNKNOWN_FLAG');
    await expect(client.ping()).resolves.toEqual({});
  });

  it('an unknown tool is a protocol error', async () => {
    await expect(client.callTool({ name: 'stores_delete', arguments: {} })).rejects.toThrow(/no tool "stores_delete"/);
  });
});

describe('--allow-writes', () => {
  it('adds the write tools and never a destructive one', async () => {
    const { client } = await connect(['--allow-writes']);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['chats_grep', 'stores_mkdir', 'memories_keystone', 'characters_archive']));
      for (const forbidden of [
        'stores_delete', 'stores_rmdir', 'db_sql', 'db_optimize', 'maintenance_run', 'instances_restore_key', 'lock_override',
        'instances_remove', 'instances_list', 'plugins_link', 'plugins_create', 'themes_install', 'themes_validate',
        'stores_sync', 'stores_export', 'characters_export', 'memories_maintain', 'db_backup',
      ]) {
        expect(names).not.toContain(forbidden);
      }
      const stores = tools.find((t) => t.name === 'stores_write');
      expect(Object.keys(stores.inputSchema.properties)).toEqual(['store', 'path', 'content', 'base64', 'write', 'dry-run']);
      expect(stores.annotations.readOnlyHint).toBe(false);
      // A guarded write without write: true changes nothing: its preview, and
      // WRITE_REQUIRED (the preview needs no server; applying it would).
      const memory = '00000801-0000-4000-8000-000000000000';
      const r = await client.callTool({ name: 'memories_keystone', arguments: { id: memory } });
      expect(r.isError).toBe(true);
      expect(r.structuredContent.error.code).toBe('WRITE_REQUIRED');
      expect(r.structuredContent.error.details).toBeTruthy();
      const dry = await client.callTool({ name: 'memories_keystone', arguments: { id: memory, 'dry-run': true } });
      expect(dry.structuredContent).toEqual(expect.objectContaining({ ok: true, data: expect.objectContaining({ dryRun: true }) }));
    } finally {
      await client.close();
    }
  });
});
