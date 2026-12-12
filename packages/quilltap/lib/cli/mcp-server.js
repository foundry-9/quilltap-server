'use strict';

/**
 * `quilltap mcp`: the catalogue's commands served to an MCP (Model Context
 * Protocol) client over stdio, for one instance (spec 4.17 CLI surface, §5.9).
 *
 * **Transport.** Newline-delimited JSON-RPC 2.0: one message per line on
 * stdin, one per line on stdout. Written by hand; the CLI has no MCP runtime
 * dependency. stdout carries protocol messages only: `output.claimForProtocol`
 * makes this module's `send` the only writer of stdout and sends anything else
 * written there to stderr, where the notes go too.
 *
 * **Methods.** `initialize` (the client's protocol version when it is one this
 * server speaks, else the newest), `notifications/initialized`, `ping`,
 * `tools/list`, `tools/call`. Any other request is -32601, bad params -32602,
 * a line that is not JSON -32700, a message that is not a JSON-RPC request
 * -32600. A request other than `initialize` and `ping` before `initialize` is
 * -32600. Notifications are never answered.
 *
 * **The rule.** Over MCP, a write changes the pinned instance's own data,
 * through its stores, memories and characters, and nothing else. A tool never
 * takes a host file or folder path (to read from or to write to), never
 * changes the instance registry, themes or plugins, and never fetches from the
 * internet. The catalogue marks what falls outside it `mcp: false`, on an
 * entry (not a tool) or on an argument or flag (not an input).
 *
 * **Tools.** One per catalogue entry that runs, is not hidden, is `read` (and
 * `write` too under --allow-writes), never `destructive`, not `stream`, not
 * interactive, not one whose class depends on its input (`db sql`), not
 * marked `mcp: false`, and not in `start`, `mcp`, `help`, `commands`,
 * `completion`, `dev`, `lock`, `instances` or `plugins`. The name is the
 * command path with `_` for spaces and hyphens (`chats_grep`). The input
 * schema is the entry's arguments and its own visible flags not marked
 * `mcp: false`, class and list flags included, global flags never; an
 * argument or flag that raises the command to a class this server does not
 * serve is left out (`--force` that overwrites; `--repair` without
 * --allow-writes). A call that sends an input the listed schema leaves out is
 * refused. The output schema is the --json envelope, success or
 * failure, around the entry's own output schema.
 *
 * **Calls.** A call's arguments are untrusted input. They become a command
 * line (the entry's words, `--flag=value` for each flag, `--`, the
 * positional arguments) that goes through the CLI's own parser and its
 * checks, then through the dispatcher (`execute`), with the globals pinned:
 * the instance, --json, --quiet, --no-input, and --read-only unless the
 * server was started with --allow-writes. An argument the tool does not take
 * is refused, as an unknown flag is. A guarded write (`characters archive`,
 * `memories keystone`, …) still needs its `write: true`; without it the call
 * fails with WRITE_REQUIRED and the preview in `error.details`, and with
 * `dry-run: true` the preview is the result. Calls run one at a time. Each
 * gets a fresh context, so a server-backed tool finds the server and checks
 * its identity on every call (one may start or stop between calls). The
 * instance is resolved and its key loaded once, at start.
 */

const output = require('./output');
const { parseLine } = require('./args');
const { CliUsageError, toCliError } = require('./errors');
const { effectOf } = require('./effects');
const { CLASS_RANK } = require('./catalogue');

/** The protocol versions this server speaks, newest first (spec §5.9). */
const PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);

/**
 * Namespaces never served: the server itself, the CLI's own commands,
 * diagnostics and the lock, and the two that act outside the pinned
 * instance's data (the instance registry, plugins).
 */
const NEVER_SERVED = Object.freeze(['start', 'mcp', 'help', 'commands', 'completion', 'dev', 'lock', 'instances', 'plugins']);

/** The longest protocol line read (bytes); a longer one is answered -32700 and dropped. */
const MAX_LINE_BYTES = 8 * 1024 * 1024;

/** The most tool calls waiting or running at once; one more is answered -32000. */
const MAX_PENDING_CALLS = 64;

/** JSON-RPC error codes. */
const RPC = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SERVER_BUSY: -32000,
});

/** The forms `parseTimeArg` takes, for a time flag's description. */
const TIME_FORMS = 'an ISO date or time, now, today, yesterday, or a span such as 30m, 12h, 7d';

// ---------- which commands are tools ----------

/** The tool name of a command: its path with `_` for spaces and hyphens. */
function toolName(entry) {
  return entry.name.replace(/[ -]/g, '_');
}

/** Whether `entry` is served, by itself (its arguments aside). */
function servable(entry, { allowWrites = false } = {}) {
  if (!entry.handler || entry.hidden || entry.aliasOf || entry.mcp === false) return false;
  if (NEVER_SERVED.includes(entry.name.split(' ')[0])) return false;
  if (entry.stream || entry.interactive || entry.needsInput || entry.dynamicEffect) return false;
  if (entry.json === false) return false;
  if (entry.effect === 'read') return true;
  return entry.effect === 'write' && allowWrites;
}

/** The widest class this server runs: write under --allow-writes, else read. */
function servedRank(allowWrites) {
  return CLASS_RANK[allowWrites ? 'write' : 'read'];
}

/** Whether a `raises` key (a flag, or '<arg>') keeps the command within the served class. */
function keyServed(entry, key, allowWrites) {
  const raised = (entry.raises || {})[key];
  return raised === undefined || CLASS_RANK[raised] <= servedRank(allowWrites);
}

/** Whether an argument or flag is an input of a tool: visible, not marked `mcp: false`, within the served class. */
function inputServed(entry, spec, key, allowWrites) {
  return !spec.hidden && spec.mcp !== false && keyServed(entry, key, allowWrites);
}

/**
 * The arguments and flags a tool takes. The class flags (--write,
 * --dry-run) are inputs only when the tool can write here: a write entry
 * under --allow-writes, or one whose served inputs raise it to a write.
 */
function toolInputs(entry, allowWrites) {
  const args = (entry.args || []).filter((a) => inputServed(entry, a, `<${a.name}>`, allowWrites));
  const all = entry.args || [];
  if (all.slice(0, args.length).some((a, i) => a !== args[i])) {
    // Positionals are passed in order, so only trailing ones can be left out.
    throw new Error(`mcp: "${entry.name}" leaves out an argument that is not the last`);
  }
  const plain = (entry.flags || []).filter((f) => f.name !== 'write' && f.name !== 'dry-run' && inputServed(entry, f, f.name, allowWrites));
  const writes = allowWrites && (entry.effect === 'write' ||
    [...plain.map((f) => f.name), ...args.map((a) => `<${a.name}>`)].some((k) => (entry.raises || {})[k] === 'write'));
  const flags = (entry.flags || []).filter((f) => plain.includes(f) ||
    ((f.name === 'write' || f.name === 'dry-run') && writes && inputServed(entry, f, f.name, allowWrites)));
  return { args, flags };
}

function describe(spec) {
  return spec.summary ? String(spec.summary) : undefined;
}

/** The JSON Schema of one flag's value. */
function flagSchema(flag) {
  const schema = {};
  switch (flag.type) {
    case 'boolean':
      schema.type = 'boolean';
      break;
    case 'integer':
      schema.type = 'integer';
      if (flag.min !== undefined) schema.minimum = flag.min;
      if (flag.max !== undefined) schema.maximum = flag.max;
      break;
    case 'number':
      schema.type = 'number';
      if (flag.min !== undefined) schema.minimum = flag.min;
      if (flag.max !== undefined) schema.maximum = flag.max;
      break;
    case 'enum':
      schema.type = 'string';
      schema.enum = [...flag.values];
      break;
    default:
      schema.type = 'string';
  }
  const text = describe(flag);
  if (flag.type === 'time') schema.description = `${text ? `${text}. ` : ''}Takes ${TIME_FORMS}.`;
  else if (text) schema.description = text;
  return schema;
}

/** The JSON Schema of one positional argument's value. */
function argSchema(arg) {
  const schema = arg.variadic ? { type: 'array', items: { type: 'string' } } : { type: 'string' };
  const text = describe(arg);
  if (text) schema.description = text;
  return schema;
}

function inputSchema({ args, flags }) {
  const properties = {};
  for (const a of args) properties[a.name] = argSchema(a);
  for (const f of flags) properties[f.name] = flagSchema(f);
  const required = args.filter((a) => a.required).map((a) => a.name);
  const schema = { type: 'object', properties };
  if (required.length) schema.required = required;
  schema.additionalProperties = false;
  return schema;
}

// ---------- the output schema: the envelope ----------

const STR = { type: 'string' };
const STR_OR_NULL = { type: ['string', 'null'] };
const INSTANCE = {
  anyOf: [
    { type: 'null' },
    { type: 'object', required: ['name', 'source'], properties: { name: STR_OR_NULL, source: STR_OR_NULL } },
  ],
};
const WARNINGS = {
  type: 'array',
  items: { type: 'object', required: ['code', 'message'], properties: { code: STR, message: STR } },
};
const INT_OR_NULL = { type: ['integer', 'null'] };
const PAGE = {
  type: 'object',
  required: ['limit', 'offset', 'returned', 'total', 'more', 'next'],
  properties: {
    limit: INT_OR_NULL,
    offset: { type: 'integer' },
    returned: { type: 'integer' },
    total: INT_OR_NULL,
    more: { type: 'boolean' },
    next: { anyOf: [{ type: 'null' }, { type: 'object', required: ['offset'], properties: { offset: { type: 'integer' } } }] },
  },
};
const ERROR = {
  type: 'object',
  required: ['code', 'message'],
  properties: { code: STR, message: STR, hint: STR, candidates: { type: 'array' } },
};

/** The envelope around `data` (§5.4): a success carrying it, or a failure. */
function outputSchema(entry, schemas) {
  const data = (entry.output && schemas[entry.output]) || {};
  return {
    type: 'object',
    anyOf: [
      {
        type: 'object',
        required: ['ok', 'command', 'instance', 'data', 'warnings'],
        properties: { ok: { const: true }, command: STR, instance: INSTANCE, data, page: PAGE, warnings: WARNINGS },
      },
      {
        type: 'object',
        required: ['ok', 'command', 'instance', 'error', 'warnings'],
        properties: { ok: { const: false }, command: STR_OR_NULL, instance: INSTANCE, error: ERROR, warnings: WARNINGS },
      },
    ],
  };
}

function toolDescription(entry, allowWrites) {
  const parts = [`${entry.summary}.`];
  if (entry.details) parts.push(entry.details);
  parts.push('The result is the quilltap --json envelope: { ok, command, instance, data, page, warnings } or { ok: false, error }.');
  if (allowWrites && (entry.effect === 'write' || Object.keys(entry.raises || {}).some((k) => keyServed(entry, k, true)))) {
    parts.push('Writes: a change that needs --write on the command line needs write: true here; dry-run: true previews it.');
  }
  return parts.join(' ');
}

/**
 * The tools this server lists, in catalogue order: `[{ tool, entry, args,
 * flags, keys }]`, `tool` being what `tools/list` sends.
 */
function buildTools({ allowWrites = false, catalogue = require('./catalogue').loadCatalogue(), schemas = require('./catalogue/schemas').loadSchemas() } = {}) {
  const records = [];
  const seen = new Set();
  for (const entry of catalogue.entries) {
    if (!servable(entry, { allowWrites })) continue;
    const name = toolName(entry);
    if (seen.has(name)) throw new Error(`mcp: two commands make the tool name "${name}"`);
    seen.add(name);
    const inputs = toolInputs(entry, allowWrites);
    // Read-only unless the tool takes an argument that raises it to a write.
    const keys = [...inputs.flags.map((f) => f.name), ...inputs.args.map((a) => `<${a.name}>`)];
    const readOnly = entry.effect === 'read' && keys.every((k) => (entry.raises || {})[k] === undefined);
    records.push({
      entry,
      args: inputs.args,
      flags: inputs.flags,
      keys: new Set([...inputs.args.map((a) => a.name), ...inputs.flags.map((f) => f.name)]),
      tool: {
        name,
        title: `quilltap ${entry.name}`,
        description: toolDescription(entry, allowWrites),
        inputSchema: inputSchema(inputs),
        outputSchema: outputSchema(entry, schemas),
        annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false },
      },
    });
  }
  return records;
}

// ---------- a call ----------

function badValue(message) {
  return new CliUsageError('BAD_VALUE', message);
}

/** The command-line tokens of one flag's value. */
function flagTokens(flag, value, tool) {
  const label = `"${flag.name}" (tool ${tool})`;
  switch (flag.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw badValue(`${label} takes true or false.`);
      return value ? [`--${flag.name}`] : [];
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) throw badValue(`${label} takes a whole number.`);
      return [`--${flag.name}=${value}`];
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw badValue(`${label} takes a number.`);
      return [`--${flag.name}=${value}`];
    default:
      if (typeof value !== 'string') throw badValue(`${label} takes a string.`);
      return [`--${flag.name}=${value}`];
  }
}

/**
 * The command line a call's arguments make: the entry's words, each flag as
 * `--name=value` (or `--name` for true), `--`, then the positional arguments
 * in order, so nothing a client sends can be read as a flag or a command
 * word. A null value is the same as none.
 */
function argvFor(record, given) {
  const tool = record.tool.name;
  for (const key of Object.keys(given)) {
    if (!record.keys.has(key)) {
      throw new CliUsageError('UNKNOWN_FLAG', `The tool ${tool} takes no argument "${key}".`, {
        hint: record.keys.size ? `It takes: ${[...record.keys].join(', ')}.` : 'It takes no arguments.',
      });
    }
  }
  const flags = [];
  for (const flag of record.flags) {
    const value = given[flag.name];
    if (value === undefined || value === null) continue;
    flags.push(...flagTokens(flag, value, tool));
  }
  const words = [];
  let skipped = null;
  for (const arg of record.args) {
    const value = given[arg.name];
    if (value === undefined || value === null) {
      if (!skipped) skipped = arg;
      continue;
    }
    if (skipped) {
      throw new CliUsageError('MISSING_ARGUMENT', `"${arg.name}" was given without "${skipped.name}", which comes before it.`);
    }
    if (arg.variadic) {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw badValue(`"${arg.name}" (tool ${tool}) takes a list of strings.`);
      words.push(...value);
    } else {
      if (typeof value !== 'string') throw badValue(`"${arg.name}" (tool ${tool}) takes a string.`);
      words.push(value);
    }
  }
  return [...record.entry.name.split(' '), ...flags, '--', ...words];
}

/**
 * Run one tool call; never throws. Returns the envelope, success or failure.
 * `state` is `{ resolved, allowWrites, globals, catalogue }`.
 */
async function runCall(record, given, state) {
  const { entry } = record;
  const failure = (err) => output.errorEnvelope({
    command: entry.name,
    instance: entry.instance === 'none' ? null : state.resolved,
    error: toCliError(err),
    warnings: [],
  });
  const previous = output.out();
  let envelope = null;
  try {
    const parsed = parseLine(argvFor(record, given), state.catalogue);
    if (parsed.help || parsed.version || parsed.entry !== entry || Object.keys(parsed.globals).length) {
      // The line is built from the tool's own keys only; anything else is a bug here.
      throw new Error(`mcp: the arguments for ${record.tool.name} did not make a "quilltap ${entry.name}" line`);
    }
    // The second lock: no old spelling (its rewrite is not this tool's
    // line), only the inputs the tool offers, and never more than this server
    // serves, whatever the arguments raised.
    if (parsed.notices && parsed.notices.length) {
      throw new CliUsageError('UNKNOWN_FLAG', `The tool ${record.tool.name} takes no old spelling over MCP (${parsed.notices.map((n) => n.from).join(', ')}). Nothing was run.`);
    }
    // What the listed input schema offers is all a call may use.
    const offered = new Set(Object.keys(record.tool.inputSchema.properties));
    const argNames = (entry.args || []).map((a) => a.name);
    const offeredArgs = argNames.filter((n) => offered.has(n));
    const extra = Object.keys(parsed.flags).filter((k) => !offered.has(k) || argNames.includes(k));
    const variadic = (entry.args || []).some((a) => a.variadic && offered.has(a.name));
    if (extra.length || (!variadic && parsed.args.length > offeredArgs.length)) {
      throw new CliUsageError(
        'UNKNOWN_FLAG',
        `The tool ${record.tool.name} does not take ${extra.length ? extra.map((k) => `"${k}"`).join(', ') : 'that many arguments'} over MCP. Nothing was run.`,
      );
    }
    const effect = effectOf(entry, parsed);
    if (CLASS_RANK[effect] > servedRank(state.allowWrites)) {
      throw new CliUsageError(
        'READ_ONLY',
        `Refused: this MCP server ${state.allowWrites ? 'never runs a command that removes or overwrites data' : 'is read-only (started without --allow-writes)'}, and these arguments make "quilltap ${entry.name}" ${effect === 'destructive' ? 'remove or overwrite data' : 'write'}. Nothing was changed.`,
      );
    }
    const sink = output.setCurrent(output.createOutput({
      json: true,
      quiet: true,
      noInput: true,
      stdinReserved: true,
      full: Boolean(state.globals.full),
      blobs: state.globals.blobs || null,
    }));
    const { execute } = require('./dispatch');
    await execute({ ...parsed, globals: { ...state.globals } }, sink, {
      emit: (env) => { envelope = env; },
      instance: entry.instance === 'none' ? null : state.resolved,
    });
    if (!envelope) throw new Error(`mcp: "quilltap ${entry.name}" gave no result`);
    return envelope;
  } catch (err) {
    return failure(err);
  } finally {
    output.setCurrent(previous);
  }
}

// ---------- the protocol ----------

function response(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function errorResponse(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function isId(id) {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The protocol, without the streams: `handleLine(line)` reads one line and
 * answers through `send(message)`; `idle()` resolves when no call is running.
 *
 * @param {object} opts
 * @param {object} opts.resolved     the instance, resolved once
 * @param {boolean} [opts.allowWrites]
 * @param {object} opts.globals      the globals every call runs with
 * @param {(message: object) => void} opts.send
 * @param {string} opts.version      serverInfo.version
 * @param {(line: string) => void} [opts.log]  a note on stderr
 */
function createServer({ resolved, allowWrites = false, globals, send, version, log = () => {}, catalogue = require('./catalogue').loadCatalogue(), maxPending = MAX_PENDING_CALLS }) {
  const records = buildTools({ allowWrites, catalogue });
  const byName = new Map(records.map((r) => [r.tool.name, r]));
  const state = { resolved, allowWrites, globals, catalogue };
  let initialized = false;
  let queue = Promise.resolve();
  const running = new Set();

  function initialize(id, params) {
    if (initialized) return send(errorResponse(id, RPC.INVALID_REQUEST, 'Invalid Request: the server is already initialized.'));
    if (!isObject(params) || typeof params.protocolVersion !== 'string') {
      return send(errorResponse(id, RPC.INVALID_PARAMS, 'Invalid params: initialize needs params.protocolVersion (a string).'));
    }
    const protocolVersion = PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0];
    initialized = true;
    const client = isObject(params.clientInfo) && typeof params.clientInfo.name === 'string' ? params.clientInfo.name : 'a client';
    log(`mcp: ${client} connected (protocol ${protocolVersion}).`);
    return send(response(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'quilltap', version },
    }));
  }

  function listTools(id, params) {
    if (params !== undefined && !isObject(params)) {
      return send(errorResponse(id, RPC.INVALID_PARAMS, 'Invalid params: tools/list takes an object.'));
    }
    if (params && params.cursor !== undefined) {
      return send(errorResponse(id, RPC.INVALID_PARAMS, 'Invalid params: no such cursor (every tool is in the first page).'));
    }
    return send(response(id, { tools: records.map((r) => r.tool) }));
  }

  function callTool(id, params) {
    if (!isObject(params) || typeof params.name !== 'string') {
      return send(errorResponse(id, RPC.INVALID_PARAMS, 'Invalid params: tools/call needs params.name (a string).'));
    }
    const record = byName.get(params.name);
    if (!record) return send(errorResponse(id, RPC.INVALID_PARAMS, `Invalid params: no tool "${params.name}".`));
    if (params.arguments !== undefined && params.arguments !== null && !isObject(params.arguments)) {
      return send(errorResponse(id, RPC.INVALID_PARAMS, 'Invalid params: tools/call arguments must be an object.'));
    }
    const given = params.arguments || {};
    if (running.size >= maxPending) {
      return send(errorResponse(id, RPC.SERVER_BUSY, `Server busy: ${maxPending} calls are already waiting; try again when one has answered.`));
    }
    // One call at a time: the next starts when this one has answered.
    const job = queue.then(async () => {
      const started = Date.now();
      const envelope = await runCall(record, given, state);
      log(`mcp: ${record.tool.name} ${envelope.ok ? 'ok' : envelope.error.code} (${Date.now() - started} ms)`);
      send(response(id, {
        content: [{ type: 'text', text: JSON.stringify(envelope) }],
        structuredContent: envelope,
        isError: !envelope.ok,
      }));
    }).catch((err) => {
      send(errorResponse(id, RPC.INTERNAL_ERROR, `Internal error: ${err && err.message ? err.message : String(err)}`));
    });
    queue = job;
    running.add(job);
    job.finally(() => running.delete(job));
    return undefined;
  }

  /** Read one line and answer it (or not, for a notification). */
  function handleLine(line) {
    const text = String(line).trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      send(errorResponse(null, RPC.PARSE_ERROR, 'Parse error: the line is not JSON.'));
      return;
    }
    if (Array.isArray(msg)) {
      send(errorResponse(null, RPC.INVALID_REQUEST, 'Invalid Request: batches are not supported; send one message per line.'));
      return;
    }
    if (!isObject(msg)) {
      send(errorResponse(null, RPC.INVALID_REQUEST, 'Invalid Request: a message is a JSON object.'));
      return;
    }
    const notification = !('id' in msg);
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      // A response to a request (this server sends none) needs no answer.
      if (notification || 'result' in msg || 'error' in msg) return;
      send(errorResponse(isId(msg.id) ? msg.id : null, RPC.INVALID_REQUEST, 'Invalid Request: expected jsonrpc "2.0" and a method.'));
      return;
    }
    if (notification) {
      // notifications/initialized and the rest: nothing to answer, nothing to do.
      return;
    }
    if (!isId(msg.id)) {
      send(errorResponse(null, RPC.INVALID_REQUEST, 'Invalid Request: id must be a string or a number.'));
      return;
    }
    const { id, method, params } = msg;
    switch (method) {
      case 'initialize':
        initialize(id, params);
        return;
      case 'ping':
        send(response(id, {}));
        return;
      case 'tools/list':
      case 'tools/call':
        if (!initialized) {
          send(errorResponse(id, RPC.INVALID_REQUEST, 'Invalid Request: send initialize first.'));
          return;
        }
        if (method === 'tools/list') listTools(id, params);
        else callTool(id, params);
        return;
      default:
        send(errorResponse(id, RPC.METHOD_NOT_FOUND, `Method not found: ${method}`));
    }
  }

  return {
    handleLine,
    idle: () => Promise.all([...running]).then(() => undefined),
    tools: records,
  };
}

/**
 * Serve on `input`/`stream` until `input` ends (or a reader closes stdout),
 * then wait for the call in flight. Claims `stream` for the protocol while it
 * runs (lib/cli/output.js).
 */
async function serve({ input = process.stdin, stream = process.stdout, divert = process.stderr, maxLineBytes = MAX_LINE_BYTES, ...opts }) {
  const channel = output.claimForProtocol(stream, divert);
  try {
    const server = createServer({ ...opts, send: (m) => channel.send(m) });
    await readLines(input, {
      maxBytes: maxLineBytes,
      onLine: (line) => server.handleLine(line),
      onOversize: () => channel.send(errorResponse(null, RPC.PARSE_ERROR, `Parse error: a line longer than ${maxLineBytes} bytes was dropped.`)),
      stopWhen: stream === process.stdout ? (stop) => output.onPipeClosed(stop) : null,
    });
    await server.idle();
  } finally {
    channel.release();
  }
}

/**
 * Read `input` line by line (LF; a trailing CR is trimmed by the reader of
 * the line) until it ends. Never holds more than `maxBytes` of one line: a
 * longer line is dropped up to its newline, and `onOversize` is called once
 * for it. `stopWhen(stop)` may end the reading early.
 */
function readLines(input, { maxBytes, onLine, onOversize, stopWhen = null }) {
  return new Promise((resolve) => {
    let parts = [];
    let size = 0;
    let dropping = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.removeListener('close', onEnd);
      resolve();
    };
    const take = (piece) => {
      if (dropping) return;
      if (size + piece.length > maxBytes) {
        dropping = true;
        parts = [];
        size = 0;
        onOversize();
        return;
      }
      parts.push(piece);
      size += piece.length;
    };
    function onData(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      let start = 0;
      for (;;) {
        const nl = buf.indexOf(0x0a, start);
        if (nl === -1) {
          take(buf.subarray(start));
          return;
        }
        take(buf.subarray(start, nl));
        if (!dropping) onLine(Buffer.concat(parts).toString('utf8'));
        parts = [];
        size = 0;
        dropping = false;
        start = nl + 1;
      }
    }
    function onEnd() {
      if (!dropping && size > 0) onLine(Buffer.concat(parts).toString('utf8'));
      parts = [];
      finish();
    }
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('close', onEnd);
    if (stopWhen) stopWhen(() => { input.pause(); finish(); });
  });
}

/**
 * `quilltap mcp --instance <name> [--allow-writes]`: resolve the instance
 * (explicit only: exit 2 without --instance or --data-dir), load its key
 * without ever asking, and serve until stdin closes.
 */
async function mcp(input, ctx) {
  // stdin is the protocol: nothing may ever be asked on it.
  ctx.out.noInput = true;
  const allowWrites = Boolean(input.flags['allow-writes']);
  if (allowWrites) ctx.refuseIfReadOnly('write', 'with --allow-writes');
  const resolved = ctx.instance();
  const { loadDbKey, pinDbKey } = require('../db-helpers');
  pinDbKey(resolved.dataDir, await loadDbKey(resolved.dataDir, resolved.passphrase));
  require('./colour').disableColour();

  const g = input.globals || {};
  const globals = {
    ...(g.instance ? { instance: g.instance } : { dataDir: g.dataDir }),
    ...(g.passphrase ? { passphrase: g.passphrase } : {}),
    ...(g.port !== undefined ? { port: g.port } : {}),
    ...(g.serverUrl ? { serverUrl: g.serverUrl } : {}),
    ...(g.full ? { full: true } : {}),
    ...(g.blobs ? { blobs: g.blobs } : {}),
    json: true,
    quiet: true,
    noInput: true,
    ...(allowWrites ? {} : { readOnly: true }),
  };
  const { version } = require('./help');
  const label = resolved.instanceName ? `instance "${resolved.instanceName}"` : resolved.root;
  const count = buildTools({ allowWrites }).length;
  ctx.out.note(`quilltap mcp: serving ${label}, ${allowWrites ? 'reads and writes' : 'read-only'}, ${count} tools, on stdio.`);
  await serve({ resolved, allowWrites, globals, version: version(), log: (line) => ctx.out.note(line) });
  return undefined;
}

module.exports = {
  PROTOCOL_VERSIONS,
  NEVER_SERVED,
  MAX_LINE_BYTES,
  MAX_PENDING_CALLS,
  RPC,
  toolName,
  servable,
  buildTools,
  argvFor,
  runCall,
  createServer,
  serve,
  handlers: { mcp },
};
