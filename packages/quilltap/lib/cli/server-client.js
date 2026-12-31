'use strict';

/**
 * The CLI's one door to a running Quilltap server (spec 4.17 CLI surface,
 * §5.6). Nothing else in `lib/` builds a server URL or calls `fetch` (the
 * theme registry's two downloads excepted, which fetch from the internet, not
 * from a Quilltap server); `cli-chokepoints.test.js` holds that.
 *
 * **Finding the server.** `locateServer(globals, instance)` looks, in order,
 * at `--server-url` (else `QUILLTAP_URL`), then `--port`, then the resolved
 * instance's lock when the lock is held by a live server and records a port.
 * The lock also records the address the server is bound to, so a server that
 * listens on one network address is asked there and not at `localhost`.
 * Otherwise there is no server. No port is ever guessed: 3000 is only the
 * port `quilltap start` listens on by default.
 *
 * **Identity.** `findServer` then asks the server's status endpoint
 * (`GET /api/v1/system/status`, five seconds) which lock record it holds and
 * compares its `pid` and `startedAt` with the instance's lock file:
 *
 *   confirmed    they match: this is the instance's server
 *   unsupported  the endpoint is missing (404; a server older than this
 *                CLI): an IDENTITY_UNCHECKED warning, and the call goes on
 *   unchecked    the server holds no lock it can report (still starting, or
 *                a development server after a hot reload), or no lock can be
 *                read here and no instance was named (a remote --server-url):
 *                an IDENTITY_UNCHECKED warning, and the call goes on
 *
 * Every other outcome is exit 6: SERVER_NOT_RUNNING (no server found),
 * SERVER_UNREACHABLE (an address, but no answer), WRONG_INSTANCE (another
 * instance's server, or something that is not Quilltap, answered) and
 * SERVER_LOCKED (the server is waiting for its passphrase and holds no
 * instance yet).
 *
 * **Requests.** `client.request(method, path, opts)` sends one request with a
 * time limit (`AbortSignal.timeout`, 30 seconds unless the call says
 * otherwise) and returns the parsed answer, or throws a CliError: exit 6 when
 * no answer came, and the code for the HTTP status otherwise (400 → 2,
 * 404 → 3, 409 → 7, 423 → 5, 5xx → 1; the server's own `DEST_EXISTS` → 7).
 * `client.send` is the same exchange without the throw on an HTTP failure,
 * for callers that word a failure themselves.
 */

const { isIPv6 } = require('net');
const { CliError, CliUsageError, codeForHttpStatus } = require('./errors');

/** The status endpoint the identity check asks. */
const STATUS_PATH = '/api/v1/system/status';
/** How long the identity check waits for the status endpoint. */
const PROBE_TIMEOUT_MS = 5000;
/** How long a request waits unless the call says otherwise. */
const DEFAULT_TIMEOUT_MS = 30000;
/** For work the server may take minutes over (a sync, a reindex, an archive). */
const LONG_TIMEOUT_MS = 10 * 60 * 1000;

/** Where an instance came from when no flag or environment variable named it. */
const DEFAULT_SOURCES = new Set(['registered-default', 'platform-default']);

/** Bind addresses `localhost` reaches: this machine only, or every interface. */
const LOCALHOST_BINDS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0', '[::]']);

/**
 * The name to call a server on this machine by, given the address it is bound
 * to (`--host`, or a lock's `host`): `localhost` where that reaches it, and
 * otherwise the address itself, as a URL writes it. A missing or unusable
 * address is `localhost` too. Only letters, digits, dots, hyphens and
 * underscores (or an IPv6 literal) pass: the URL goes on to the browser's
 * command line, and a lock file is only a file.
 */
function urlHostFor(bindAddress) {
  if (typeof bindAddress !== 'string') return 'localhost';
  const bare = bindAddress.trim().replace(/^\[(.*)\]$/, '$1');
  const written = isIPv6(bare) ? `[${bare}]` : bare;
  if (!/^(\[[0-9a-f:.]+\]|[\w.-]+)$/i.test(written)) return 'localhost';
  let hostname;
  try {
    ({ hostname } = new URL(`http://${written}`));
  } catch {
    return 'localhost';
  }
  return LOCALHOST_BINDS.has(hostname) ? 'localhost' : hostname;
}

/**
 * The base URL of a server on this machine at `port`, bound to `bindAddress`
 * when that is known. The one place the CLI spells it.
 */
function localBaseUrl(port, bindAddress) {
  return `http://${urlHostFor(bindAddress)}:${port}`;
}

/**
 * A server URL from `--server-url` or `QUILLTAP_URL`, checked and without a
 * trailing slash. A value that is not an http(s) URL is a usage error.
 */
function normaliseServerUrl(raw, where) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new CliUsageError('BAD_VALUE', `${where} is not a URL: "${raw}".`, {
      hint: 'Give the server\'s address, such as http://localhost:3005 or https://quilltap.example.net.',
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CliUsageError('BAD_VALUE', `${where} must be an http:// or https:// URL, not "${raw}".`);
  }
  if (url.search || url.hash) {
    throw new CliUsageError('BAD_VALUE', `${where} takes the server's address only, without a query or fragment: "${raw}".`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Whether an instance was named (a flag or QUILLTAP_DATA_DIR), not a default. */
function instanceWasNamed(instance) {
  return Boolean(instance) && !DEFAULT_SOURCES.has(instance.source);
}

/** "Sandbox", or the folder when the instance has no registered name. */
function instanceLabel(instance) {
  if (!instance) return 'this instance';
  return instance.instanceName ? `"${instance.instanceName}"` : `at ${instance.root || instance.dataDir}`;
}

/** The command that starts this instance's server. */
function startCommandFor(instance) {
  if (instance && instance.instanceName && instance.source !== 'environment') return `quilltap start --instance ${instance.instanceName}`;
  if (instance && instanceWasNamed(instance)) return `quilltap start --data-dir ${instance.root}`;
  return 'quilltap start';
}

/** The `--instance`/`--data-dir` words that name this instance on a command line. */
function instanceFlagFor(instance) {
  if (instance && instance.instanceName && instance.source !== 'environment') return ` --instance ${instance.instanceName}`;
  if (instance && instanceWasNamed(instance)) return ` --data-dir ${instance.root}`;
  return '';
}

/** A port a lock records, when it is a usable one. */
function lockPort(lock) {
  return lock && Number.isInteger(lock.port) && lock.port >= 1 && lock.port <= 65535 ? lock.port : null;
}

/** The instance's lock, as `getLockStatus` reads and judges it; null with no instance. */
function lockStatusFor(instance) {
  if (!instance || !instance.dataDir) return null;
  return require('../lock-helpers').getLockStatus(instance.dataDir);
}

/**
 * Where the server is, from the flags, the environment and the lock; no
 * network. Returns `{ baseUrl, source, lock, reason }`: `source` is
 * 'server-url' (the flag), 'environment' (QUILLTAP_URL), 'port' or 'lock';
 * `baseUrl` and `source` are null when there is no server, and `reason` then
 * says why, in words that finish "(…)". `lock` is the instance's lock status
 * (`getLockStatus`), whatever the source, for the identity check.
 */
function locateServer(globals = {}, instance = null, env = process.env) {
  const lock = lockStatusFor(instance);
  if (globals.serverUrl) {
    return { baseUrl: normaliseServerUrl(globals.serverUrl, '--server-url'), source: 'server-url', lock, reason: null };
  }
  if (env.QUILLTAP_URL && String(env.QUILLTAP_URL).trim()) {
    return { baseUrl: normaliseServerUrl(env.QUILLTAP_URL, 'QUILLTAP_URL'), source: 'environment', lock, reason: null };
  }
  const port = lock && lock.state === 'active' ? lockPort(lock.lock) : null;
  if (globals.port !== undefined && globals.port !== null) {
    // The port of this instance's own server: the lock knows its address.
    const host = port === globals.port ? lock.lock.host : undefined;
    return { baseUrl: localBaseUrl(globals.port, host), source: 'port', lock, reason: null };
  }
  if (port !== null) {
    return { baseUrl: localBaseUrl(port, lock.lock.host), source: 'lock', lock, reason: null };
  }
  return { baseUrl: null, source: null, lock, reason: noServerReason(lock) };
}

/** Why the lock names no server, for the not-running message. */
function noServerReason(lock) {
  if (!lock) return 'no instance was resolved';
  switch (lock.state) {
    case 'absent': return 'it has no lock';
    case 'stale': return `its lock is stale: ${lock.reason}`;
    case 'suspect': return `its lock looks suspect: ${lock.reason}`;
    case 'corrupt': return 'its lock file cannot be read';
    case 'active':
      if (require('../lock-helpers').heldByCliCommand(lock)) {
        return `its lock is held by another quilltap command, process ${lock.lock.pid}`;
      }
      return `its lock is held (${lock.reason}) but records no port; the server predates port recording`;
    default: return `its lock is ${lock.state}`;
  }
}

// ---------- the network ----------

/** The connection-level cause of a failed fetch: its `code` (ECONNREFUSED, …) or its name. */
function failureCause(err) {
  if (!err) return null;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'timeout';
  const cause = err.cause || err;
  if (cause && cause.code) return cause.code;
  if (cause && Array.isArray(cause.errors)) {
    const inner = cause.errors.find((e) => e && e.code);
    if (inner) return inner.code;
  }
  return null;
}

/** "within 5 seconds", "within 2 minutes" */
function seconds(ms) {
  if (ms < 1000) return `${ms} ms`;
  if (ms >= 120000 && ms % 60000 === 0) return `${ms / 60000} minutes`;
  const s = Math.round(ms / 1000);
  return `${s} second${s === 1 ? '' : 's'}`;
}

/** Parse a body as JSON; null when it is empty or is not JSON. */
function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Ask a server's status endpoint, once. Never throws. Returns
 * `{ reachable: true, httpStatus, body }` when an HTTP answer came (body is
 * the parsed JSON, or null), or `{ reachable: false, cause, message }`.
 */
async function probeStatus(baseUrl, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetch(`${baseUrl}${STATUS_PATH}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { reachable: false, cause: failureCause(err), message: err && err.message ? err.message : String(err) };
  }
  let text = '';
  try {
    text = await res.text();
  } catch { /* an answer with an unreadable body is still an answer */ }
  return { reachable: true, httpStatus: res.status, body: parseJson(text) };
}

/**
 * Wait until the status endpoint at `baseUrl` gives an HTTP answer, asking
 * every `intervalMs`, for at most `timeoutMs`. Resolves true when it answered,
 * false when the time ran out or `signal` was aborted (`quilltap start -o`,
 * whose server may exit before it listens).
 */
async function waitForServer(baseUrl, { timeoutMs = 120000, intervalMs = 500, signal = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!(signal && signal.aborted)) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    const probe = await probeStatus(baseUrl, { timeoutMs: Math.min(PROBE_TIMEOUT_MS, left) });
    if (probe.reachable) return true;
    if (signal && signal.aborted) return false;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, Math.min(intervalMs, Math.max(0, deadline - Date.now())));
      if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  return false;
}

// ---------- the identity check ----------

/**
 * What the status answer says about the server at `located.baseUrl`, against
 * the instance's lock. Returns `{ identity, warning }` (warning a
 * `{ code, message }` or null), or throws the exit-6 CliError.
 */
function judgeIdentity(probe, located, instance) {
  const at = located.baseUrl;
  const label = instanceLabel(instance);
  if (probe.httpStatus === 404) {
    return {
      identity: 'unsupported',
      warning: {
        code: 'IDENTITY_UNCHECKED',
        message: `The server at ${at} has no status endpoint (it is older than this CLI), so it was not confirmed to hold instance ${label}.`,
      },
    };
  }
  if (probe.httpStatus < 200 || probe.httpStatus >= 300) {
    throw new CliError('SERVER_ERROR', `The server at ${at} answered its status check with HTTP ${probe.httpStatus}.`, {
      hint: 'Check its log, or restart it.',
    });
  }
  const body = probe.body;
  if (!body || body.service !== 'quilltap') {
    throw new CliError('WRONG_INSTANCE', `The server at ${at} did not answer as a Quilltap server.`, {
      hint: `Pass --port or --server-url for instance ${label}'s server, or start it.`,
    });
  }
  if (!body.lock) {
    if (body.locked) {
      throw new CliError(
        'SERVER_LOCKED',
        `The Quilltap server at ${at} is locked: it is waiting for its passphrase and holds no instance yet.`,
        { hint: 'Unlock it in the browser (or the desktop app), then run the command again.' },
      );
    }
    return {
      identity: 'unchecked',
      warning: {
        code: 'IDENTITY_UNCHECKED',
        message: `The server at ${at} reports no instance lock (it may still be starting), so it was not confirmed to hold instance ${label}.`,
      },
    };
  }

  const record = located.lock && located.lock.lock ? located.lock.lock : null;
  if (record) {
    if (record.pid === body.lock.pid && record.startedAt === body.lock.startedAt) {
      return { identity: 'confirmed', warning: null };
    }
    throw new CliError(
      'WRONG_INSTANCE',
      `The server at ${at} is not the one holding instance ${label} (it reports process ${body.lock.pid}, started ` +
        `${body.lock.startedAt}; the lock records process ${record.pid}${located.lock.state === 'active' ? '' : `, ${located.lock.state}`}).`,
      { hint: `Pass --port or --server-url for ${label}'s server, or start it with "${startCommandFor(instance)}".` },
    );
  }
  if (instanceWasNamed(instance)) {
    throw new CliError(
      'WRONG_INSTANCE',
      `The server at ${at} is not the one holding instance ${label} (it reports process ${body.lock.pid}, started ` +
        `${body.lock.startedAt}; ${label} has ${located.lock && located.lock.state === 'corrupt' ? 'an unreadable lock' : 'no lock'}).`,
      { hint: `Start ${label}'s server with "${startCommandFor(instance)}", or drop --instance/--data-dir to talk to the server at ${at}.` },
    );
  }
  return {
    identity: 'unchecked',
    warning: {
      code: 'IDENTITY_UNCHECKED',
      message: `No instance lock could be read here to check the server at ${at} against; no instance was named.`,
    },
  };
}

/** The exit-6 error for "no server found": the spec's not-running message. */
function notRunningError(located, instance) {
  return new CliError(
    'SERVER_NOT_RUNNING',
    `No Quilltap server is running for instance ${instanceLabel(instance)} (${located.reason}). ` +
      `Start it with "${startCommandFor(instance)}" or the desktop app.`,
    {
      hint: 'A server that is waiting for its passphrase holds no lock until it is unlocked; ' +
        'to reach a server the lock does not name, pass --port or --server-url (or set QUILLTAP_URL).',
    },
  );
}

/** The exit-6 error for "an address, but no answer". */
function unreachableError(probe, located, instance, timeoutMs) {
  const how = probe.cause === 'timeout'
    ? `within ${seconds(timeoutMs)}`
    : probe.cause === 'ECONNREFUSED' ? '(the connection was refused)' : `(${probe.message})`;
  if (located.source === 'lock') {
    const record = located.lock.lock;
    return new CliError(
      'SERVER_UNREACHABLE',
      `Instance ${instanceLabel(instance)} is held by a running server (process ${record.pid}, port ${record.port}), ` +
        `but nothing answered at ${located.baseUrl} ${how}. It may still be starting.`,
      { hint: `Check "quilltap status${instanceFlagFor(instance)}".` },
    );
  }
  const from = located.source === 'server-url' ? '--server-url' : located.source === 'environment' ? 'QUILLTAP_URL' : '--port';
  return new CliError('SERVER_UNREACHABLE', `Nothing answered at ${located.baseUrl} (from ${from}) ${how}.`, {
    hint: `Check the address, or start the server with "${startCommandFor(instance)}".`,
  });
}

/** The error with the command's reason for needing the server put first in its hint. */
function withWhy(err, why) {
  if (why) err.hint = err.hint ? `${why}\n${err.hint}` : why;
  return err;
}

/**
 * Find the server for `instance` and check that it is the one holding it.
 * Returns `{ baseUrl, source, identity, lock, status, warnings }`: `status`
 * is the status endpoint's answer (null for an older server), `warnings` the
 * `{ code, message }` to pass on. Throws the exit-6 CliError (or
 * SERVER_ERROR for a status endpoint that fails). `why` (one line on why the
 * command needs the server) leads the hint of a not-running or unreachable
 * error.
 */
async function findServer(globals, instance, { probeTimeoutMs = PROBE_TIMEOUT_MS, env = process.env, why = null } = {}) {
  const located = locateServer(globals, instance, env);
  if (!located.baseUrl) throw withWhy(notRunningError(located, instance), why);
  const probe = await probeStatus(located.baseUrl, { timeoutMs: probeTimeoutMs });
  if (!probe.reachable) throw withWhy(unreachableError(probe, located, instance, probeTimeoutMs), why);
  const { identity, warning } = judgeIdentity(probe, located, instance);
  return {
    baseUrl: located.baseUrl,
    source: located.source,
    identity,
    lock: located.lock,
    status: identity === 'unsupported' ? null : probe.body,
    warnings: warning ? [warning] : [],
  };
}

/**
 * What `quilltap status` and `doctor` report about the server: never throws
 * for its state. Returns null when no server is found, else
 * `{ url, source, reachable, identity, version, uptimeSeconds, ready, locked,
 * problem }` — `identity` is 'confirmed', 'unsupported', 'unchecked',
 * 'wrong-instance', 'locked' or null (unreachable); `problem` is the CliError
 * a server-backed command would have failed with, or null.
 */
async function describeServer(globals, instance, { probeTimeoutMs = PROBE_TIMEOUT_MS, env = process.env } = {}) {
  const located = locateServer(globals, instance, env);
  if (!located.baseUrl) return null;
  const probe = await probeStatus(located.baseUrl, { timeoutMs: probeTimeoutMs });
  const base = {
    url: located.baseUrl,
    source: located.source,
    reachable: probe.reachable,
    identity: null,
    version: null,
    uptimeSeconds: null,
    ready: null,
    locked: null,
    problem: null,
  };
  if (!probe.reachable) {
    return { ...base, problem: unreachableError(probe, located, instance, probeTimeoutMs) };
  }
  const body = probe.body && probe.body.service === 'quilltap' ? probe.body : null;
  if (body) {
    Object.assign(base, {
      version: typeof body.version === 'string' ? body.version : null,
      uptimeSeconds: Number.isFinite(body.uptimeSeconds) ? body.uptimeSeconds : null,
      ready: typeof body.ready === 'boolean' ? body.ready : null,
      locked: typeof body.locked === 'boolean' ? body.locked : null,
    });
  }
  try {
    const { identity, warning } = judgeIdentity(probe, located, instance);
    return { ...base, identity, warning };
  } catch (err) {
    const identity = err.code === 'SERVER_LOCKED' ? 'locked' : err.code === 'WRONG_INSTANCE' ? 'wrong-instance' : null;
    return { ...base, identity, problem: err };
  }
}

// ---------- requests ----------

/**
 * The sentence a server's error body carries: its `message`, else its `error`
 * (a string that is not blank), else null. The server's own `errorSentence`
 * (lib/api/contract/errors.ts) through the generated core, so the CLI shows
 * what the web app shows; __tests__/unit/lib/api/error-body-cases.fixture.json
 * holds both to the same answers. Every command that words a refusal itself
 * reads the body through this.
 */
function errorSentence(payload) {
  return require('../cli-core.generated').errorSentence(payload) ?? null;
}

/**
 * A server's refusal as a CliError: the server's own DEST_EXISTS is a
 * conflict (7); otherwise the code for the HTTP status (400 → 2, 404 → 3,
 * 409 → 7, 423 → 5, 5xx → 1). The message is `prefix: <the body's sentence>`
 * (`errorSentence`; a body whose sentence is its `error` adds the issues it
 * lists in `details`, which a validation failure's `message` already sums
 * up), plus the "older server" note on an unknown `?action=`. `details`
 * carries the status, the server's code and its answer.
 */
function httpError(status, payload, { prefix = null, action = null } = {}) {
  const serverCode = payload && typeof payload.code === 'string' ? payload.code : null;
  const sentence = errorSentence(payload);
  let msg = sentence || `HTTP ${status}`;
  if (sentence !== payload?.message && Array.isArray(payload?.details) && payload.details.length > 0) {
    msg += ': ' + payload.details
      .map((d) => `${Array.isArray(d.path) && d.path.length ? d.path.join('.') + ' ' : ''}${d.message || ''}`.trim())
      .join('; ');
  }
  if (action && status === 400 && /unknown action|invalid action|unsupported action/i.test(msg)) {
    msg += ` (is the server older than this CLI? '${action}' needs a matching Quilltap server)`;
  }
  const code = serverCode === 'DEST_EXISTS' ? 'DEST_EXISTS' : codeForHttpStatus(status);
  return new CliError(code, prefix ? `${prefix}: ${msg}` : msg, {
    details: { status, code: serverCode, response: payload === undefined ? null : payload },
  });
}

/**
 * The client for a found server. `send` returns `{ status, ok, body, buffer,
 * response }` and throws only when no answer came; `request` also throws
 * `httpError` on a non-2xx answer and returns the parsed body (or the bytes
 * with `as: 'buffer'`, or the Response with `as: 'response'`).
 *
 * Options: `body` (an object is sent as JSON; FormData, a string or a Buffer
 * as it is), `headers`, `timeoutMs` (default 30 s; `null` for none),
 * `stream` (the time limit covers the wait for the headers only, for an
 * answer that streams), `as` ('json' | 'buffer' | 'response'), `why` (one
 * line on why the command needs the server, added to the no-answer hint),
 * `action` (the `?action=` name, for the "older server" note), `prefix` (the
 * failure message's start).
 */
function createClient(found, instance) {
  const client = {
    baseUrl: found.baseUrl,
    source: found.source,
    identity: found.identity,
    lock: found.lock,
    status: found.status,
    url(path) {
      return `${found.baseUrl}${path}`;
    },
    async send(method, path, opts = {}) {
      const { body, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, stream = false, as = 'json', why = null } = opts;
      const init = { method, headers: { ...headers } };
      if (body !== undefined) {
        const raw = typeof body === 'string' || Buffer.isBuffer(body) ||
          (typeof FormData !== 'undefined' && body instanceof FormData);
        init.body = raw ? body : JSON.stringify(body);
        if (!raw && !init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
      }
      let timer = null;
      const controller = new AbortController();
      if (timeoutMs) {
        if (stream) {
          timer = setTimeout(() => controller.abort(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), timeoutMs);
          init.signal = controller.signal;
        } else {
          init.signal = AbortSignal.timeout(timeoutMs);
        }
      }
      let res;
      let text = null;
      let buffer = null;
      try {
        res = await fetch(client.url(path), init);
        if (timer) clearTimeout(timer);
        if (as === 'response') return { status: res.status, ok: res.ok, body: null, buffer: null, response: res };
        if (as === 'buffer' && res.ok) buffer = Buffer.from(await res.arrayBuffer());
        else text = await res.text();
      } catch (err) {
        if (timer) clearTimeout(timer);
        const cause = failureCause(err);
        const how = cause === 'timeout' ? `within ${seconds(timeoutMs)}` : `(${err && err.message ? err.message : err})`;
        throw new CliError(
          'SERVER_UNREACHABLE',
          `The server at ${found.baseUrl} did not answer ${method} ${path.replace(/\?.*$/, '')} ${how}.`,
          { hint: [why, `Check "quilltap status${instanceFlagFor(instance)}".`].filter(Boolean).join('\n') },
        );
      }
      return { status: res.status, ok: res.ok, body: text === null ? null : parseJson(text), text, buffer, response: null };
    },
    async request(method, path, opts = {}) {
      const r = await client.send(method, path, opts);
      if (!r.ok) {
        if (opts.as === 'response') return r.response;
        throw httpError(r.status, r.body, { prefix: opts.prefix || null, action: opts.action || null });
      }
      if (opts.as === 'buffer') return r.buffer;
      if (opts.as === 'response') return r.response;
      return r.body;
    },
  };
  return client;
}

/**
 * The client for a command's run: find the server, check it, and return a
 * client. `need` is the command's: 'always' throws when there is no usable
 * server; 'optional' warns (NO_SERVER) and returns null so the command can
 * carry on without it. `out` is the output sink, for the warnings and the
 * note naming where the port came from; `why` is findServer's.
 */
async function connect(globals, instance, { need = 'always', out = null, env = process.env, why = null } = {}) {
  let found;
  try {
    found = await findServer(globals, instance, { env, why });
  } catch (err) {
    if (need === 'optional' && err instanceof CliError && err.exitCode === 6) {
      if (out) out.warn('NO_SERVER', `${err.message} Carried on without the server.`);
      return null;
    }
    throw err;
  }
  if (out) {
    if (found.source === 'lock') out.note(`Using the server at ${found.baseUrl} (from the instance lock)`);
    for (const w of found.warnings) out.warn(w.code, w.message);
  }
  return createClient(found, instance);
}

module.exports = {
  STATUS_PATH,
  PROBE_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  LONG_TIMEOUT_MS,
  localBaseUrl,
  locateServer,
  probeStatus,
  waitForServer,
  findServer,
  describeServer,
  connect,
  createClient,
  errorSentence,
  httpError,
  instanceLabel,
  startCommandFor,
};
