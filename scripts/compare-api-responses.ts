#!/usr/bin/env tsx
/**
 * The 5.0 port's V3 proof: one request to every API route file, recorded
 * before the flip (Next answers the API) and after it (our router does), and
 * the two recordings compared (docs/developer/features/v5-0-server.md §6, V3).
 *
 *   npx tsx scripts/compare-api-responses.ts record --base-url http://localhost:3005 --out /some/dir/before.json
 *   npx tsx scripts/compare-api-responses.ts diff /some/dir/before.json /some/dir/after.json
 *
 * `record` options:
 *   --base-url <url>       the server to ask (required); run it against the V4test scratch instance only
 *   --out <file>           where the recording goes (required); refused inside this repository
 *   --timeout-ms <n>       per request, default 30000
 *   --first-chunk-ms <n>   how long to wait for an event stream's first chunk, default 2000
 *   --no-discover          use a made-up id for every `[id]`, never a real one
 *
 * `diff` prints every difference and exits 1 when any is not on the allowlist
 * below (`ALLOWLIST`, `VOLATILE_BODY_KEYS`), 0 otherwise. Expected differences
 * are printed too, each with the reason it is expected.
 *
 * **The route list is the route table's.** One request per row of
 * `server/http/route-table.generated.ts`, which `scripts/generate-route-table.ts`
 * writes from its walk of the route files (`app/api` before V3,
 * `server/routes` after), so the script needs no change across the move. Each
 * record is keyed by method and URL pattern, not by file.
 *
 * **What is sent.** Nothing that can create, change or delete anything, and
 * nothing that calls an LLM or image provider:
 * - A route whose `GET` has a default operation the registry marks `read` gets
 *   a plain `GET`. A route whose `GET` takes only actions gets the one read
 *   action named in `GET_ACTION_OVERRIDES`, or none (a 400 before any handler).
 * - A route with no `GET` gets its first declared verb with an undeclared
 *   `?action=`, which `checkDeclaredAction` refuses with a 400 before the
 *   start-up wait, the context or the handler; its ids are made up as well,
 *   and no body is sent.
 * - Route parameters: `MISSING_ID`, a fixed UUID no instance holds, for every
 *   id; made-up names for `[...path]`, `[scenarioPath]`, `[name]`,
 *   `[pluginName]` and `[themeId]`. With discovery on (the default), a `GET`
 *   whose path starts `/api/v1/<resource>/[id]` for one of `DISCOVER` uses the
 *   lowest id that resource's list `GET` answers, so a few detail reads compare
 *   a real 200; every other parameter of such a path stays made up.
 * - The browser's headers: `Host` from the base URL, `Sec-Fetch-Site:
 *   same-origin`, and on a non-`GET` an `Origin` of the base URL, as a same-origin
 *   `fetch()` sends them. `Accept-Encoding: identity`, except on the one request
 *   that asks for gzip.
 * - Requests go one at a time, each with a timeout. An event stream is read up
 *   to its first chunk (or `--first-chunk-ms`) and then aborted.
 *
 * Besides the route rows, `SPECIAL_REQUESTS`: a trailing slash, an unknown
 * `/api` path, a `HEAD`, an `OPTIONS`, a cross-site `Origin`, an undeclared
 * `?action=`, a 405, a gzip-compressed answer, an event stream's head and the
 * landing page's redirect.
 *
 * The recording is sorted, stable JSON: per request its status, reason
 * phrase, full response header set, and the body as a kind, a decoded byte
 * count, a SHA-256 digest (of the JSON with sorted keys and volatile values
 * blanked, for a JSON body) and a short excerpt. Its output is attached to the
 * row report and never committed.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';

import { API } from '../lib/api/contract';
import type { OperationSpec, RouteSpec, Verb } from '../lib/api/contract/define';
import { PAGE_CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from '../server/http/security-headers';
import { ROUTE_TABLE } from '../server/http/route-table.generated';

const ROOT = path.resolve(__dirname, '..');
const FORMAT_VERSION = 1;

// ---------------------------------------------------------------------------
// The request plan
// ---------------------------------------------------------------------------

/** A UUID no instance holds: every made-up id. Fixed, so both recordings send the same URL. */
const MISSING_ID = '7d1c9a52-3b0e-4f6a-9c2d-5e8b0a1f4c37';

/** An action no route declares: `checkDeclaredAction` answers it 400 before anything runs. */
const UNDECLARED_ACTION = 'compare-probe-undeclared';

/** Made-up values for parameters that are not ids. */
const NAMED_PARAMS: Record<string, string> = {
  path: 'compare-probe-nonexistent/does-not-exist.txt',
  scenarioPath: 'compare-probe-does-not-exist.md',
  name: 'qtap-plugin-compare-probe-nonexistent',
  pluginName: 'qtap-plugin-compare-probe-nonexistent',
  themeId: 'compare-probe-nonexistent-theme',
};

/**
 * Resources whose list `GET` is read for a real id. Every one is a plain,
 * registry-`read` list; the id is used only in `GET`s of `/api/v1/<name>/[id]…`.
 * `files` gives one real stored-bytes answer (`/api/v1/files/[id]`), whose own
 * sandbox policy the comparison should show unchanged.
 */
const DISCOVER = ['characters', 'chats', 'files', 'mount-points', 'projects', 'tags'] as const;

/**
 * Routes whose `GET` takes only actions: the read action to send. Each is
 * registry-`read`, answers from memory or the database, and calls no provider.
 * A route not listed here gets a `GET` with no action, a 400.
 */
const GET_ACTION_OVERRIDES: Partial<Record<string, string>> = {
  '/api/v1/documents': 'accessible-stores',
  '/api/v1/scenario-builder': 'capabilities',
  '/api/v1/system/conversation-summaries': 'regenerate', // reports whether a regeneration is running
  '/api/v1/system/plugins': 'state',
  '/api/v1/system/tools': 'job-concurrency',
};

/** The verbs tried, in this order, for a route that has no `GET`. */
const NON_GET_ORDER: readonly Verb[] = ['POST', 'PUT', 'PATCH', 'DELETE'];

interface PlannedRequest {
  /** The record key: `<METHOD> <pattern>` for a route row, `special:<name>` otherwise. */
  id: string;
  /** Why this request, in one line. */
  note: string;
  method: string;
  /** Path and query. */
  url: string;
  headers: Record<string, string>;
  /** The route row's pattern, when the request is for one. */
  pattern: string | null;
}

/** Headers a same-origin browser `fetch()` sends, for `base`. */
function browserHeaders(base: URL, method: string): Record<string, string> {
  const headers: Record<string, string> = {
    host: base.host,
    accept: '*/*',
    'accept-encoding': 'identity',
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'cors',
    'user-agent': 'quilltap-compare-api-responses/1',
  };
  if (method !== 'GET' && method !== 'HEAD') headers.origin = base.origin;
  return headers;
}

/** The pattern with every parameter filled. `realId`, when given, fills the first `[id]`. */
function fillPattern(pattern: string, realId: string | null): string {
  let usedReal = false;
  return pattern
    .split('/')
    .map((part) => {
      const rest = /^\[\[?\.\.\.(\w+)\]\]?$/.exec(part);
      if (rest) return NAMED_PARAMS[rest[1]] ?? NAMED_PARAMS.path;
      const param = /^\[(\w+)\]$/.exec(part);
      if (!param) return part;
      if (param[1] === 'id' && realId && !usedReal) {
        usedReal = true;
        return encodeURIComponent(realId);
      }
      const named = NAMED_PARAMS[param[1]];
      return encodeURIComponent(named ?? MISSING_ID);
    })
    .join('/');
}

/** The method exports a route file declares, read from its source (for the three families outside the registry). */
function exportedMethods(file: string): string[] {
  const source = readFileSync(path.join(ROOT, file), 'utf8');
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].filter((method) =>
    new RegExp(`export\\s+(?:const|async\\s+function|function)\\s+${method}\\b|export\\s*\\{[^}]*\\b${method}\\b`).test(source),
  );
}

/** The discovered resource whose real id a `GET` of `pattern` may use, or null. */
function discoverResourceFor(pattern: string): string | null {
  const match = /^\/api\/v1\/([^/]+)\/\[id\]/.exec(pattern);
  return match && (DISCOVER as readonly string[]).includes(match[1]) ? match[1] : null;
}

interface RowPlan {
  method: string;
  action: string | null;
  note: string;
}

/** What to send to one route row, or a reason no safe request exists. */
function planRow(pattern: string, file: string): RowPlan | { refused: string } {
  const spec = (API as Record<string, RouteSpec>)[pattern] as RouteSpec | undefined;

  if (!spec) {
    // /api/plugin-routes, /api/themes/fonts, /api/themes/assets: not in the registry.
    if (exportedMethods(file).includes('GET')) {
      return { method: 'GET', action: null, note: 'outside the registry; GET of a path nothing serves' };
    }
    return { refused: 'outside the registry and exports no GET' };
  }

  const get = spec.GET;
  if (get) {
    const override = GET_ACTION_OVERRIDES[pattern];
    if (override) {
      const op: OperationSpec | undefined = get.actions?.[override];
      if (!op) return { refused: `override action "${override}" is not declared on GET` };
      if (op.effect !== 'read' || op.returns === 'sse') return { refused: `override action "${override}" is not a plain read` };
      return { method: 'GET', action: override, note: `GET ?action=${override} (${op.summary})` };
    }
    if (get.default) {
      if (get.default.effect !== 'read') return { refused: `GET default is "${get.default.effect}"` };
      if (get.default.returns === 'sse') return { refused: 'GET default is an event stream' };
      return { method: 'GET', action: null, note: `GET (${get.default.summary})` };
    }
    return { method: 'GET', action: null, note: 'GET takes only actions; none sent, so a 400 before any handler' };
  }

  const verb = NON_GET_ORDER.find((v) => spec[v]);
  if (!verb) return { refused: 'the registry entry declares no verb' };
  return {
    method: verb,
    action: UNDECLARED_ACTION,
    note: `no GET; ${verb} with an undeclared action, refused 400 before any handler, no body`,
  };
}

/** The route rows' requests. `discovered` maps a resource to the real id to use, if any. */
function planRoutes(base: URL, discovered: Record<string, string | null>): { planned: PlannedRequest[]; refused: string[] } {
  const planned: PlannedRequest[] = [];
  const refused: string[] = [];
  for (const row of ROUTE_TABLE) {
    const plan = planRow(row.pattern, row.file);
    if ('refused' in plan) {
      refused.push(`${row.pattern}: ${plan.refused}`);
      continue;
    }
    const resource = plan.method === 'GET' ? discoverResourceFor(row.pattern) : null;
    const realId = resource ? discovered[resource] ?? null : null;
    const query = plan.action !== null ? `?action=${encodeURIComponent(plan.action)}` : '';
    planned.push({
      id: `${plan.method} ${row.pattern}`,
      note: realId ? `${plan.note}; real ${resource} id` : plan.note,
      method: plan.method,
      url: fillPattern(row.pattern, realId) + query,
      headers: browserHeaders(base, plan.method),
      pattern: row.pattern,
    });
  }
  return { planned, refused };
}

/** The requests that are not one per route row. */
function specialRequests(base: URL): PlannedRequest[] {
  const special = (
    name: string,
    note: string,
    method: string,
    url: string,
    extra: Record<string, string> = {},
  ): PlannedRequest => ({
    id: `special:${name}`,
    note,
    method,
    url,
    headers: { ...browserHeaders(base, method), ...extra },
    pattern: null,
  });
  return [
    special('trailing-slash', 'a trailing slash: Next redirects 308, the router answers it', 'GET', '/api/v1/tags/'),
    special('unknown-api', 'an /api path no route file answers', 'GET', '/api/nope'),
    special('head', 'HEAD, answered from GET with no body', 'HEAD', '/api/v1/tags'),
    special('options', 'an /api OPTIONS, answered 204 by the origin gate', 'OPTIONS', '/api/v1/tags'),
    special('cross-site-origin', 'a cross-site browser request, refused 403 by the origin gate', 'GET', '/api/v1/tags', {
      origin: 'https://compare-probe.invalid',
      'sec-fetch-site': 'cross-site',
    }),
    special('undeclared-action', 'an undeclared ?action= on GET, 400', 'GET', `/api/v1/tags?action=${UNDECLARED_ACTION}`),
    special('method-not-allowed', 'a method the route does not export (tags has GET and POST), 405', 'PATCH', '/api/v1/tags', {}),
    special('gzip', 'a large JSON answer to a client that accepts only gzip', 'GET', '/api/v1/system/api-schema', {
      'accept-encoding': 'gzip',
    }),
    special(
      'event-stream',
      'an event stream (a progress reader for a made-up id): its head, then up to its first chunk',
      'GET',
      `/api/v1/search-replace?action=global-progress&id=${MISSING_ID}`,
      { accept: 'text/event-stream' },
    ),
    special('page-root', 'a page navigation: the landing redirect, sent before any rendering', 'GET', '/', {
      accept: 'text/html',
      'sec-fetch-site': 'none',
      'sec-fetch-mode': 'navigate',
    }),
  ];
}

// ---------------------------------------------------------------------------
// Sending and recording
// ---------------------------------------------------------------------------

/** Bodies past this are cut, digested as far as read, and marked truncated. */
const BODY_CAP_BYTES = 64 * 1024 * 1024;
const EXCERPT_CHARS = 240;

/**
 * JSON keys whose values change between two runs of one server, blanked before
 * a JSON body is digested, by route. Each says why.
 */
const VOLATILE_BODY_KEYS: Record<string, { keys: readonly string[]; reason: string }> = {
  'GET /api/health': { keys: ['timestamp', 'uptime', 'latencyMs'], reason: 'the clock and the process uptime' },
  'GET /api/v1/system/status': {
    keys: ['uptimeSeconds', 'lock'],
    reason: 'the process uptime, and the instance-lock record of the process that answers (a new pid and start time per boot)',
  },
  'GET /api/v1/session': { keys: ['expires'], reason: 'the session expiry is computed from the clock' },
  'GET /api/v1/system/dynamic-backgrounds': { keys: ['url'], reason: 'the collage URL carries a fresh random seed on every call' },
  'GET /api/v1/system/startup-status': {
    keys: ['startedAt', 'timestamp', 'at', 'time', 'elapsedMs', 'durationMs', 'events'],
    reason: 'the start-up record of one boot: its times and its event log',
  },
};

interface BodyRecord {
  kind: 'empty' | 'json' | 'text' | 'binary' | 'event-stream' | 'undecodable';
  /** Decoded bytes read (for an event stream, those of the first chunk). */
  bytes: number;
  /** Bytes on the wire, when a `Content-Encoding` was decoded. */
  encodedBytes?: number;
  digest: string;
  excerpt: string | null;
  /** For a JSON object its sorted keys, for an array its length. */
  shape?: string;
  truncated?: true;
  /** The keys blanked before the digest (`VOLATILE_BODY_KEYS`). */
  volatileKeys?: readonly string[];
  /** For an event stream: whether a chunk arrived within `--first-chunk-ms`. */
  firstChunk?: boolean;
  decodeError?: string;
}

interface ResponseRecord {
  id: string;
  note: string;
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  status: number | null;
  statusMessage: string | null;
  /** Lower-cased names; repeated headers joined with ", " (`set-cookie` with "\n"). */
  headers: Record<string, string>;
  body: BodyRecord | null;
  error: string | null;
}

interface Recording {
  meta: {
    tool: string;
    format: number;
    recordedAt: string;
    baseUrl: string;
    routeRows: number;
    discover: boolean;
    discovered: Record<string, string | null>;
    refused: string[];
  };
  records: ResponseRecord[];
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** `value` with object keys sorted, at every depth. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** `value` with every property named in `keys` replaced by a marker, at every depth. */
function blankKeys(value: unknown, keys: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => blankKeys(item, keys));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = keys.has(key) ? '<volatile>' : blankKeys(item, keys);
    }
    return out;
  }
  return value;
}

function stableJson(value: unknown, indent?: number): string {
  return JSON.stringify(sortKeys(value), null, indent);
}

function headerMap(raw: string[]): Record<string, string> {
  const grouped = new Map<string, string[]>();
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i].toLowerCase();
    const list = grouped.get(name) ?? [];
    list.push(raw[i + 1]);
    grouped.set(name, list);
  }
  const out: Record<string, string> = {};
  for (const name of [...grouped.keys()].sort()) {
    out[name] = grouped.get(name)!.join(name === 'set-cookie' ? '\n' : ', ');
  }
  return out;
}

function decode(buffer: Buffer, encoding: string | undefined): Buffer {
  switch ((encoding ?? '').trim().toLowerCase()) {
    case '':
    case 'identity':
      return buffer;
    case 'gzip':
    case 'x-gzip':
      return zlib.gunzipSync(buffer);
    case 'br':
      return zlib.brotliDecompressSync(buffer);
    case 'deflate':
      return zlib.inflateSync(buffer);
    default:
      throw new Error(`unknown Content-Encoding "${encoding}"`);
  }
}

function excerptOf(text: string): string {
  return text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}…` : text;
}

function describeBody(id: string, headers: Record<string, string>, wire: Buffer, truncated: boolean): BodyRecord {
  const encoding = headers['content-encoding'];
  let decoded: Buffer;
  try {
    decoded = truncated ? wire : decode(wire, encoding);
  } catch (error) {
    return { kind: 'undecodable', bytes: wire.length, digest: sha256(wire), excerpt: null, decodeError: String(error) };
  }
  const base: Partial<BodyRecord> = {};
  if (decoded !== wire) base.encodedBytes = wire.length;
  if (truncated) base.truncated = true;

  if (decoded.length === 0) return { ...base, kind: 'empty', bytes: 0, digest: sha256(''), excerpt: null };

  const type = (headers['content-type'] ?? '').toLowerCase();
  const textual = type.includes('json') || type.startsWith('text/') || type.includes('xml') || type.includes('javascript');
  if (!textual) return { ...base, kind: 'binary', bytes: decoded.length, digest: sha256(decoded), excerpt: null };

  const text = decoded.toString('utf8');
  if (type.includes('json') && !truncated) {
    try {
      const parsed: unknown = JSON.parse(text);
      const volatile = VOLATILE_BODY_KEYS[id];
      const normalised = volatile ? blankKeys(parsed, new Set(volatile.keys)) : parsed;
      const shape = Array.isArray(parsed)
        ? `array(${parsed.length})`
        : parsed && typeof parsed === 'object'
          ? `{${Object.keys(parsed).sort().join(',')}}`
          : typeof parsed;
      return {
        ...base,
        kind: 'json',
        bytes: decoded.length,
        digest: sha256(stableJson(normalised)),
        excerpt: excerptOf(text),
        shape,
        ...(volatile ? { volatileKeys: volatile.keys } : {}),
      };
    } catch {
      // Labelled JSON that does not parse: compared as text.
    }
  }
  return { ...base, kind: 'text', bytes: decoded.length, digest: sha256(decoded), excerpt: excerptOf(text) };
}

interface SendOptions {
  timeoutMs: number;
  firstChunkMs: number;
}

/** Sends one request and records the answer. Never throws. */
function send(base: URL, planned: PlannedRequest, options: SendOptions): Promise<ResponseRecord> {
  const record: ResponseRecord = {
    id: planned.id,
    note: planned.note,
    method: planned.method,
    url: planned.url,
    requestHeaders: planned.headers,
    status: null,
    statusMessage: null,
    headers: {},
    body: null,
    error: null,
  };
  const transport = base.protocol === 'https:' ? https : http;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== undefined && record.error === null) record.error = error instanceof Error ? error.message : String(error);
      resolve(record);
    };

    const request = transport.request({
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port || undefined,
      method: planned.method,
      path: planned.url,
      headers: planned.method === 'GET' || planned.method === 'HEAD' ? planned.headers : { ...planned.headers, 'content-length': '0' },
      agent: false,
    });
    const timer = setTimeout(() => {
      request.destroy(new Error(`timed out after ${options.timeoutMs} ms`));
    }, options.timeoutMs);

    request.on('error', (error) => finish(error));
    request.on('response', (response) => {
      record.status = response.statusCode ?? null;
      record.statusMessage = response.statusMessage ?? null;
      record.headers = headerMap(response.rawHeaders);

      const isStream = (record.headers['content-type'] ?? '').toLowerCase().startsWith('text/event-stream');
      if (isStream) {
        // The head is here; read at most one chunk, then go away.
        const done = (chunk: Buffer | null) => {
          clearTimeout(chunkTimer);
          const text = chunk ? chunk.toString('utf8') : '';
          record.body = {
            kind: 'event-stream',
            bytes: chunk ? chunk.length : 0,
            digest: sha256(chunk ?? ''),
            excerpt: chunk ? excerptOf(text) : null,
            firstChunk: chunk !== null,
          };
          response.removeAllListeners('data');
          response.destroy();
          request.destroy();
          finish();
        };
        const chunkTimer = setTimeout(() => done(null), options.firstChunkMs);
        response.once('data', (chunk: Buffer) => done(chunk));
        response.on('error', () => undefined);
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      response.on('data', (chunk: Buffer) => {
        if (truncated) return;
        chunks.push(chunk);
        size += chunk.length;
        if (size >= BODY_CAP_BYTES) {
          truncated = true;
          record.body = describeBody(planned.id, record.headers, Buffer.concat(chunks).subarray(0, BODY_CAP_BYTES), true);
          response.destroy();
          request.destroy();
          finish();
        }
      });
      response.on('end', () => {
        if (truncated) return;
        record.body = describeBody(planned.id, record.headers, Buffer.concat(chunks), false);
        finish();
      });
      response.on('error', (error) => finish(error));
      response.on('close', () => finish(new Error('the connection closed before the body ended')));
    });
    request.end();
  });
}

/** Every string `id` of the first array of objects in `value` (breadth first). */
function idsIn(value: unknown): string[] {
  const queue: unknown[] = [value];
  while (queue.length > 0) {
    const item = queue.shift();
    if (Array.isArray(item)) {
      const ids = item
        .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>).id : undefined))
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      if (ids.length > 0) return ids;
    } else if (item && typeof item === 'object') {
      queue.push(...Object.values(item as Record<string, unknown>));
    }
  }
  return [];
}

/** The lowest id each `DISCOVER` resource's list `GET` answers, or null. Lowest, so both recordings agree while the data does. */
async function discoverIds(base: URL, options: SendOptions): Promise<Record<string, string | null>> {
  const found: Record<string, string | null> = {};
  for (const resource of DISCOVER) {
    const url = `/api/v1/${resource}`;
    const planned: PlannedRequest = {
      id: `discover:${resource}`,
      note: 'discovery',
      method: 'GET',
      url,
      headers: browserHeaders(base, 'GET'),
      pattern: url,
    };
    // Read the list in full: send() keeps only a digest, so ask again here.
    const record = await fetchJson(base, planned, options);
    const ids = record === undefined ? [] : idsIn(record).sort();
    found[resource] = ids[0] ?? null;
    console.log(`  discover ${resource}: ${found[resource] ?? '(none; a made-up id is used)'}`);
  }
  return found;
}

/** A `GET`'s JSON body, or undefined. */
function fetchJson(base: URL, planned: PlannedRequest, options: SendOptions): Promise<unknown> {
  const transport = base.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const request = transport.request({
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port || undefined,
      method: 'GET',
      path: planned.url,
      headers: planned.headers,
      agent: false,
    });
    const timer = setTimeout(() => request.destroy(new Error('timeout')), options.timeoutMs);
    request.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    request.on('response', (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', () => undefined);
      response.on('end', () => {
        clearTimeout(timer);
        if (response.statusCode !== 200) return resolve(undefined);
        try {
          resolve(JSON.parse(decode(Buffer.concat(chunks), response.headers['content-encoding']).toString('utf8')));
        } catch {
          resolve(undefined);
        }
      });
    });
    request.end();
  });
}

// ---------------------------------------------------------------------------
// Diff and its allowlist
// ---------------------------------------------------------------------------

interface Difference {
  id: string;
  field: string;
  before: unknown;
  after: unknown;
  /** Set when the difference is on the allowlist: the reason it is expected. */
  expected?: string;
  /** An expected difference on (nearly) every record, printed as a count rather than one by one. */
  summarised?: true;
}

interface AllowRule {
  reason: string;
  /** Print as a count per field, not record by record: the difference is on nearly every record. */
  summarise?: true;
  applies: (d: Difference, before: ResponseRecord, after: ResponseRecord) => boolean;
}

/**
 * `next.config.js` `headers()` sent the page policy to every path except
 * these (because a config header overrides a route's own) until V3 deleted
 * it, so the regular expression is copied here.
 */
const CSP_EXCLUDED_BEFORE = /^\/(?:api\/v1\/files\/|api\/v1\/mount-points\/|api\/themes\/|api\/v1\/chats\/[^/]+\/qtap-target|api\/v1\/system\/dynamic-backgrounds)/;

/** `Vary` tokens that may come and go; anything else in `Vary` must match. */
const VARY_TOKENS_ALLOWED = new Set([
  // V2: compression.ts adds Vary: Accept-Encoding to every compressible answer, as Next's compress did.
  'accept-encoding',
  // Next's app router adds these to what it serves; the new server sends no RSC.
  'rsc',
  'next-router-state-tree',
  'next-router-prefetch',
  'next-router-segment-prefetch',
  'next-url',
]);

const SECURITY_HEADER_NAMES = new Set(SECURITY_HEADERS.map(([name]) => name.toLowerCase()));

/**
 * Every expected difference, each with its reason. A difference that no rule
 * covers is reported as unexpected and fails the diff.
 */
const ALLOWLIST: readonly AllowRule[] = [
  {
    reason: 'Date is the wall clock.',
    summarise: true,
    applies: (d) => d.field === 'header:date',
  },
  {
    reason: 'Connection and Keep-Alive are hop-by-hop: how each server manages the socket, not the API.',
    summarise: true,
    applies: (d) => d.field === 'header:connection' || d.field === 'header:keep-alive',
  },
  {
    reason:
      'Content-Length and Transfer-Encoding are framing: each server chooses chunked or a length. The decoded body is compared by digest and byte count instead.',
    summarise: true,
    applies: (d) => d.field === 'header:content-length' || d.field === 'header:transfer-encoding',
  },
  {
    reason: "Next's own runtime headers (x-nextjs-*, x-middleware-*, x-next-*, x-powered-by): the new server has no Next on /api.",
    applies: (d) =>
      /^header:(x-nextjs-|x-middleware-|x-next-|x-powered-by$)/.test(d.field) && d.after === undefined,
  },
  {
    reason:
      "Vary: only Accept-Encoding (V2's compression, as Next's did) and Next's router tokens may come or go; every other token must match.",
    applies: (d) => {
      if (d.field !== 'header:vary') return false;
      const rest = (v: unknown) =>
        String(v ?? '')
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t && !VARY_TOKENS_ALLOWED.has(t))
          .sort()
          .join(',');
      return rest(d.before) === rest(d.after);
    },
  },
  {
    reason:
      'A JSON body with volatile values (VOLATILE_BODY_KEYS) changes length with them (an uptime of 9.5 against 10.25); its digest, taken with them blanked, is what is compared.',
    applies: (d, before, after) =>
      d.field === 'body.bytes' && before.body?.volatileKeys !== undefined && after.body?.volatileKeys !== undefined,
  },
  {
    reason: 'The reason phrase is advisory (RFC 9112 §4: a client should ignore it) and HTTP/2 has none.',
    applies: (d) => d.field === 'statusMessage',
  },
  {
    reason: 'V2 departure: a 405 carries an Allow header listing the exported methods; Next sent none.',
    applies: (d, _b, after) => d.field === 'header:allow' && after.status === 405 && d.before === undefined,
  },
  {
    reason:
      "V2 departure: a JSON answer under the five path families next.config.js excluded from the page policy now gets it (a response's own header wins; a JSON body is unaffected).",
    applies: (d, before) =>
      d.field === 'header:content-security-policy' &&
      d.before === undefined &&
      d.after === PAGE_CONTENT_SECURITY_POLICY &&
      CSP_EXCLUDED_BEFORE.test(before.url.split('?')[0]),
  },
  {
    reason: "V2 departure: the origin gate's own 403 and 204 carry the security headers.",
    applies: (d, _b, after) =>
      (after.status === 403 || after.status === 204) &&
      d.field.startsWith('header:') &&
      SECURITY_HEADER_NAMES.has(d.field.slice('header:'.length)) &&
      d.before === undefined,
  },
  {
    reason: "V2 departure: Next redirects /api/x/ to /api/x with a 308; the router answers /api/x/ directly.",
    applies: (d) => d.id === 'special:trailing-slash',
  },
  {
    reason:
      "Next answers an /api path no route file matches with its HTML not-found page; the router answers the one JSON error body (§5.2). Only the 404 status must match.",
    applies: (d) => d.id === 'special:unknown-api' && d.field !== 'status',
  },
];

function compareRecords(before: ResponseRecord, after: ResponseRecord): Difference[] {
  const out: Difference[] = [];
  const push = (field: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ id: before.id, field, before: a, after: b });
  };
  push('url', before.url, after.url);
  push('error', before.error, after.error);
  push('status', before.status, after.status);
  push('statusMessage', before.statusMessage, after.statusMessage);
  for (const name of [...new Set([...Object.keys(before.headers), ...Object.keys(after.headers)])].sort()) {
    push(`header:${name}`, before.headers[name], after.headers[name]);
  }
  const b = before.body;
  const a = after.body;
  push('body.kind', b?.kind, a?.kind);
  push('body.bytes', b?.bytes, a?.bytes);
  push('body.digest', b?.digest, a?.digest);
  push('body.shape', b?.shape, a?.shape);
  push('body.truncated', b?.truncated, a?.truncated);
  push('body.firstChunk', b?.firstChunk, a?.firstChunk);
  return out.map((d) => {
    const rule = ALLOWLIST.find((r) => r.applies(d, before, after));
    if (!rule) return d;
    return rule.summarise ? { ...d, expected: rule.reason, summarised: true as const } : { ...d, expected: rule.reason };
  });
}

function show(value: unknown): string {
  if (value === undefined) return '(absent)';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

function runDiff(beforeFile: string, afterFile: string): number {
  const before = JSON.parse(readFileSync(beforeFile, 'utf8')) as Recording;
  const after = JSON.parse(readFileSync(afterFile, 'utf8')) as Recording;
  const diffs: Difference[] = [];

  if (before.meta.format !== after.meta.format) {
    diffs.push({ id: 'meta', field: 'format', before: before.meta.format, after: after.meta.format });
  }
  if (stableJson(before.meta.discovered) !== stableJson(after.meta.discovered) || before.meta.discover !== after.meta.discover) {
    diffs.push({
      id: 'meta',
      field: 'discovered (the [id] GETs are not like for like)',
      before: before.meta.discover ? before.meta.discovered : 'off',
      after: after.meta.discover ? after.meta.discovered : 'off',
    });
  }
  if (stableJson(before.meta.refused) !== stableJson(after.meta.refused)) {
    diffs.push({ id: 'meta', field: 'refused routes', before: before.meta.refused, after: after.meta.refused });
  }

  const beforeById = new Map(before.records.map((r) => [r.id, r]));
  const afterById = new Map(after.records.map((r) => [r.id, r]));
  for (const id of [...new Set([...beforeById.keys(), ...afterById.keys()])].sort()) {
    const b = beforeById.get(id);
    const a = afterById.get(id);
    if (!b || !a) {
      diffs.push({ id, field: 'record', before: b ? 'present' : undefined, after: a ? 'present' : undefined });
      continue;
    }
    diffs.push(...compareRecords(b, a));
  }

  const unexpected = diffs.filter((d) => !d.expected);
  const expected = diffs.filter((d) => d.expected);

  console.log(`Compared ${beforeById.size} records (before) with ${afterById.size} (after).`);
  console.log(`Before: ${before.meta.baseUrl} at ${before.meta.recordedAt}; after: ${after.meta.baseUrl} at ${after.meta.recordedAt}.\n`);

  const print = (list: Difference[]) => {
    let current = '';
    for (const d of list) {
      if (d.id !== current) {
        current = d.id;
        const record = afterById.get(d.id) ?? beforeById.get(d.id);
        console.log(`  ${d.id}${record ? `  [${record.method} ${record.url}]` : ''}`);
      }
      console.log(`    ${d.field}`);
      console.log(`      before: ${show(d.before)}`);
      console.log(`      after:  ${show(d.after)}`);
      if (d.expected) console.log(`      expected: ${d.expected}`);
    }
  };

  console.log(`UNEXPECTED differences: ${unexpected.length}`);
  print(unexpected);
  console.log(`\nExpected differences (allowlisted): ${expected.length}`);
  const counted = new Map<string, number>();
  for (const d of expected.filter((e) => e.summarised)) {
    const key = `${d.field}: ${d.expected}`;
    counted.set(key, (counted.get(key) ?? 0) + 1);
  }
  for (const [key, count] of [...counted.entries()].sort()) console.log(`  ${key} (on ${count} records)`);
  print(expected.filter((e) => !e.summarised));
  console.log(`\n${unexpected.length === 0 ? 'PASS' : 'FAIL'}: ${unexpected.length} unexpected, ${expected.length} expected.`);
  return unexpected.length === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function positiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

async function runRecord(args: string[]): Promise<number> {
  const baseUrl = option(args, '--base-url');
  const out = option(args, '--out');
  if (!baseUrl || !out) {
    console.error('record needs --base-url <url> and --out <file>');
    return 2;
  }
  const outPath = path.resolve(out);
  const fromRoot = path.relative(ROOT, outPath);
  if (!fromRoot.startsWith('..') && !path.isAbsolute(fromRoot)) {
    console.error(`Refusing to write inside the repository (${outPath}): the recording is never committed.`);
    return 2;
  }
  const base = new URL(baseUrl);
  if (base.pathname !== '/' || base.search) {
    console.error('--base-url is an origin only, e.g. http://localhost:3005');
    return 2;
  }
  const options: SendOptions = {
    timeoutMs: positiveInt(option(args, '--timeout-ms'), 30_000, '--timeout-ms'),
    firstChunkMs: positiveInt(option(args, '--first-chunk-ms'), 2_000, '--first-chunk-ms'),
  };
  const discover = !args.includes('--no-discover');

  console.log(`Recording ${base.origin} (${ROUTE_TABLE.length} route rows)`);
  const discovered: Record<string, string | null> = {};
  if (discover) Object.assign(discovered, await discoverIds(base, options));

  const { planned, refused } = planRoutes(base, discovered);
  for (const line of refused) console.log(`  no safe request: ${line}`);
  const all = [...planned, ...specialRequests(base)];

  const records: ResponseRecord[] = [];
  for (const [i, request] of all.entries()) {
    const started = Date.now();
    const record = await send(base, request, options);
    records.push(record);
    console.log(
      `  [${i + 1}/${all.length}] ${request.method} ${request.url} -> ${record.status ?? 'ERR'}` +
        `${record.error ? ` (${record.error})` : ''} ${Date.now() - started} ms`,
    );
  }

  const recording: Recording = {
    meta: {
      tool: 'scripts/compare-api-responses.ts',
      format: FORMAT_VERSION,
      recordedAt: new Date().toISOString(),
      baseUrl: base.origin,
      routeRows: ROUTE_TABLE.length,
      discover,
      discovered,
      refused,
    },
    records: [...records].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
  writeFileSync(outPath, `${stableJson(recording, 2)}\n`);
  const failed = records.filter((r) => r.error).length;
  console.log(`Wrote ${records.length} records to ${outPath}${failed ? `; ${failed} had transport errors` : ''}.`);
  return 0;
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'record') return runRecord(args);
  if (command === 'diff') {
    if (args.length !== 2) {
      console.error('diff needs <before.json> <after.json>');
      return 2;
    }
    return runDiff(args[0], args[1]);
  }
  console.error(
    'Usage:\n' +
      '  npx tsx scripts/compare-api-responses.ts record --base-url <url> --out <file> [--timeout-ms N] [--first-chunk-ms N] [--no-discover]\n' +
      '  npx tsx scripts/compare-api-responses.ts diff <before.json> <after.json>',
  );
  return 2;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(2);
  },
);
