'use strict';

/**
 * The one way a `quilltap memories` verb asks the running server to do what
 * the CLI cannot: anything that calls a model, computes an embedding or
 * writes. The CLI's own database access is read-only; `maintain`,
 * `validate --repair` and `keystone` resolve what they can locally and send
 * the rest to `/api/v1/memories?action=<action>` (or, for a hand edit, the
 * memory's own PUT).
 *
 * The port comes from `resolveServerPort` (lock-helpers): an explicit
 * `--port`, else the port recorded in the `--instance` / `--data-dir`
 * instance's lock, else 3000.
 */

const { resolveServerPort } = require('./lock-helpers');
const { out } = require('./cli/output');
const { CliError, codeForHttpStatus } = require('./cli/errors');

/**
 * The CliError for a request that never got an answer: SERVER_NOT_RUNNING
 * (exit 6) when the connection was refused, so nothing listens on the port;
 * SERVER_UNREACHABLE (exit 6) for any other failure to connect. `message` is
 * the first line said to a person, `hint` the advice after it.
 */
function unreachableError(err, message, hint) {
  const cause = err && (err.cause || err);
  const refused = Boolean(cause && (cause.code === 'ECONNREFUSED' ||
    (Array.isArray(cause.errors) && cause.errors.some((e) => e && e.code === 'ECONNREFUSED'))));
  return new CliError(refused ? 'SERVER_NOT_RUNNING' : 'SERVER_UNREACHABLE', message, { hint: hint || null });
}


/**
 * Resolve the server port for a memories verb, printing the lock note (if
 * any) to stderr. `flags.ctx` is the dispatcher's context: the global
 * `--port`, and the instance `--instance`/`--data-dir` named.
 */
function resolveMemoriesServerPort(flags, { quiet = false } = {}) {
  const ctx = flags.ctx;
  const target = resolveServerPort({
    port: ctx ? ctx.globals.port : undefined,
    resolved: ctx ? ctx.namedInstance() : null,
  });
  if (target.note && !quiet) {
    // Escapes for stderr, where the lock note goes; empty when it may not carry colour.
    const E = out().palette('stderr');
    out().note(`${E.dim}${target.note}${E.reset}`);
  }
  return target;
}

/**
 * Send `body` to a memories API path on the running server and return the
 * parsed payload. Throws a CliError: SERVER_NOT_RUNNING / SERVER_UNREACHABLE
 * (exit 6) when no answer came, or the code for the HTTP status
 * (`codeForHttpStatus`: 400 → 2, 404 → 3, 409 → 7, 423 → 5, 5xx → 1) on a
 * non-2xx response, with the server's answer as `details`.
 */
async function requestMemoriesApi(flags, method, path, body, opts = {}) {
  const { why, announce, fetchImpl = fetch, action } = opts;
  const target = resolveMemoriesServerPort(flags);
  const url = `http://localhost:${target.port}${path}`;
  if (announce) announce(url);

  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw unreachableError(
      err,
      `Could not reach the Quilltap server at http://localhost:${target.port}: ${err.message}`,
      (why ? `${why}\n` : '') + target.hint,
    );
  }

  let payload = null;
  try {
    const text = await res.text();
    payload = text ? JSON.parse(text) : null;
  } catch { /* leave payload null */ }

  if (!res.ok) {
    let msg = (payload && payload.error) || `HTTP ${res.status}`;
    if (payload && Array.isArray(payload.details) && payload.details.length > 0) {
      msg += ': ' + payload.details
        .map((d) => `${Array.isArray(d.path) && d.path.length ? d.path.join('.') + ' ' : ''}${d.message || ''}`.trim())
        .join('; ');
    }
    if (action && res.status === 400 && /unknown action|invalid action/i.test(msg)) {
      msg += ` (is the server older than this CLI? '${action}' needs a matching Quilltap server)`;
    }
    throw new CliError(codeForHttpStatus(res.status), msg, { details: { status: res.status, response: payload } });
  }
  return payload;
}

/**
 * POST `body` to `/api/v1/memories?action=<action>` and return the parsed
 * payload. Throws a CliError on a connection failure or a non-2xx response
 * (see requestMemoriesApi).
 *
 * @param {object} flags            the memories verb's options, with `ctx` (the dispatcher's context)
 * @param {string} action           the `?action=` name
 * @param {object} body             JSON request body
 * @param {object} [opts]
 * @param {string} [opts.why]       one line on why the server is needed
 * @param {(msg: string) => void} [opts.announce] called with the URL before the request
 * @param {typeof fetch} [opts.fetchImpl] for tests
 */
async function postMemoriesAction(flags, action, body, opts = {}) {
  return requestMemoriesApi(flags, 'POST', `/api/v1/memories?action=${encodeURIComponent(action)}`, body, { ...opts, action });
}

/**
 * PUT a hand edit to `/api/v1/memories/<id>` (the edit chokepoint) and return
 * the parsed payload (`{ memory }`). Same options and errors as
 * {@link postMemoriesAction}.
 */
async function putMemory(flags, id, body, opts = {}) {
  return requestMemoriesApi(flags, 'PUT', `/api/v1/memories/${encodeURIComponent(id)}`, body, opts);
}

module.exports = { postMemoriesAction, putMemory, resolveMemoriesServerPort, unreachableError };
