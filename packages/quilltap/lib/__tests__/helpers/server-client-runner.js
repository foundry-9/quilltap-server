'use strict';

/**
 * Runs one call of lib/cli/server-client.js in its own Node process, with
 * Node's real `fetch` (the Jest setup replaces the test process's), and
 * prints the outcome as one line of JSON:
 *
 *   { ok: true, value, warnings }   or   { ok: false, error: { code, message, hint, exitCode }, warnings }
 *
 * The call is `process.argv[2]`, a JSON object: `{ fn, globals, instance,
 * opts, env, request }`. `fn` is findServer, describeServer, connect,
 * waitForServer or request (connect, then `client.request(method, path,
 * opts)` with `request: { method, path, opts }`). server-client.test.js drives
 * it against stub HTTP servers in the test process.
 */

const client = require('../../cli/server-client');

async function main() {
  const call = JSON.parse(process.argv[2]);
  const warnings = [];
  const notes = [];
  const out = {
    warn: (code, message) => warnings.push({ code, message }),
    note: (text) => notes.push(text),
  };
  const env = call.env || {};
  let value;
  switch (call.fn) {
    case 'findServer': {
      const found = await client.findServer(call.globals || {}, call.instance || null, { env, ...(call.opts || {}) });
      value = { baseUrl: found.baseUrl, source: found.source, identity: found.identity, warnings: found.warnings, status: found.status };
      break;
    }
    case 'describeServer': {
      const d = await client.describeServer(call.globals || {}, call.instance || null, { env, ...(call.opts || {}) });
      value = d && { ...d, problem: d.problem ? { code: d.problem.code, message: d.problem.message } : null };
      break;
    }
    case 'connect': {
      const c = await client.connect(call.globals || {}, call.instance || null, { env, out, ...(call.opts || {}) });
      value = c && { baseUrl: c.baseUrl, source: c.source, identity: c.identity };
      break;
    }
    case 'request': {
      const c = await client.connect(call.globals || {}, call.instance || null, { env, out });
      const { method, path, opts = {} } = call.request;
      const r = await c.request(method, path, opts);
      value = Buffer.isBuffer(r) ? { buffer: r.toString('utf8') } : r;
      break;
    }
    case 'waitForServer': {
      value = await client.waitForServer(call.baseUrl, call.opts || {});
      break;
    }
    default:
      throw new Error(`unknown fn ${call.fn}`);
  }
  return { ok: true, value, warnings, notes };
}

main().then(
  (r) => process.stdout.write(JSON.stringify(r)),
  (err) => process.stdout.write(JSON.stringify({
    ok: false,
    error: { code: err.code || null, message: err.message, hint: err.hint || null, exitCode: err.exitCode || null, details: err.details || null },
  })),
);
