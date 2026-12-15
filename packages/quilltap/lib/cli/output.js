'use strict';

/**
 * The CLI's one output door (spec 4.17 CLI surface, §5.4). Every result, error,
 * warning, note, table and colour a command produces goes through here.
 *
 * **Streams.** In text mode the result goes to stdout and everything else
 * (errors, warnings, notes, progress) to stderr. With `--json`, stdout carries
 * exactly one envelope and nothing else, errors included; the text form of the
 * result is not printed at all, stderr carries only notes and progress, and
 * `--quiet` silences those.
 *
 * **The sink.** The dispatcher makes one sink per run (`createOutput`) and
 * installs it (`setCurrent`); a command reaches it as `ctx.out` or, from deep
 * inside a module, as `out()`. Its methods:
 *
 *   line(...parts)     a line of the text result (stdout; nothing under --json)
 *   write(text)        raw text of the result, no newline added (likewise)
 *   prompt(text)       a question to the person: stdout, stderr under --json
 *   note(...parts)     a note on stderr; nothing under --quiet
 *   errorLine(...)     a line on stderr that is never silenced (a per-item
 *                      failure in a command that carries on)
 *   warn(code, msg)    a warning: `warnings[]` in the envelope; on stderr in
 *                      text mode (`Warning: msg`, or `{ text }` as given;
 *                      `{ text: false }` records it for the envelope only;
 *                      `{ always: true }` prints it even under --json/--quiet)
 *   streamItem(item)   one NDJSON line, for a `stream` command under --json
 *   progress(text)     drawn on stderr only when it is a terminal
 *   table(rows, opts)  the compact table (stdout)
 *   palette(stream)    colour escapes for 'stdout' or 'stderr' (lib/cli/colour.js)
 *   bytes(buf)         raw bytes of the result (a file's content); nothing under --json
 *   streamFrom(stream) a readable copied to stdout with backpressure (docs read)
 *
 * **Results.** A handler returns its data (anything but a CommandResult is
 * taken as `data`), or `result(data, { page })` for a list. It throws a
 * CliError (lib/cli/errors.js) to fail. The dispatcher prints the envelope
 * under `--json`; in text mode the handler has printed its own text.
 *
 * **Bounds.** In a list response (one with `page`), any string longer than
 * 2,000 characters is cut, with `… [+N chars]` appended, and one
 * TRUNCATED_TEXT warning counts the cut fields. Table cells are cut at 120.
 * `--full` lifts both. Single records are never cut.
 *
 * **BLOBs.** A Buffer prints as `{ "blob": { "bytes": N } }` in JSON and
 * `<blob N bytes>` in a table; `--blobs base64|hex` adds the bytes, uncut.
 */

const util = require('util');
const colour = require('./colour');

const LIST_TEXT_LIMIT = 2000;
const CELL_LIMIT = 120;
const DEFAULT_LIMIT = 50;

// ---------- results and pages ----------

class CommandResult {
  constructor(data, { page = null } = {}) {
    this.data = data === undefined ? null : data;
    this.page = page;
  }
}

/** A handler's result: `data`, and `page` when it is a list. */
function result(data, opts) {
  return new CommandResult(data, opts);
}

function isResult(value) {
  return value instanceof CommandResult;
}

/**
 * The `page` object: `{ limit, offset, returned, total, more, next }`.
 * `limit` is null under `--all`. `total` is null where counting would cost a
 * second full query; `more` must then be given (fetch one row past the limit
 * to know it). Under `--limit 0` (a count only) `more` is false and `next`
 * null.
 */
function makePage({ limit, offset = 0, returned, total = null, more }) {
  let hasMore;
  // --limit 0 asks only for the count: there is no next page to follow (a
  // script that followed `next` from offset 0 would never move on).
  if (limit === 0) hasMore = false;
  else if (typeof more === 'boolean') hasMore = more;
  else if (total !== null && total !== undefined) hasMore = offset + returned < total;
  else hasMore = false;
  return {
    limit: limit === undefined ? null : limit,
    offset,
    returned,
    total: total === undefined ? null : total,
    more: hasMore,
    next: hasMore ? { offset: offset + returned } : null,
  };
}

/**
 * `--limit`, `--offset` and `--all` as numbers: `{ limit, offset }`, where
 * `limit` is null under `--all`. `defaultLimit` is the entry's (50 unless it
 * names another).
 */
function listBounds(flags, defaultLimit = DEFAULT_LIMIT) {
  const f = flags || {};
  if (f.all && f.limit !== undefined) {
    const { CliUsageError } = require('./errors');
    throw new CliUsageError('FLAG_CONFLICT', '--all and --limit cannot go together; --all lifts the limit.');
  }
  const offset = f.offset !== undefined ? Number(f.offset) : 0;
  if (f.all) return { limit: null, offset };
  return { limit: f.limit !== undefined ? Number(f.limit) : defaultLimit, offset };
}

/**
 * One page of an in-memory list: the rows from `offset`, at most `limit` of
 * them, and the page that describes them.
 */
function pageOf(rows, { limit, offset = 0 }) {
  const all = Array.isArray(rows) ? rows : [];
  const end = limit === null || limit === undefined ? all.length : offset + limit;
  const slice = all.slice(offset, end);
  return { rows: slice, page: makePage({ limit, offset, returned: slice.length, total: all.length }) };
}

// ---------- truncation and BLOBs ----------

function cutText(text, max) {
  if (typeof text !== 'string' || text.length <= max) return text;
  return `${text.slice(0, max)}… [+${text.length - max} chars]`;
}

function isBinary(value) {
  return Buffer.isBuffer(value) || value instanceof Uint8Array;
}

function blobObject(value, mode) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  const blob = { bytes: buf.length };
  if (mode === 'base64') blob.base64 = buf.toString('base64');
  else if (mode === 'hex') blob.hex = buf.toString('hex');
  return { blob };
}

/**
 * `value` ready for JSON: Buffers as blob objects, and (when `cutAt` is a
 * number) strings over `cutAt` cut. Returns `{ value, cut }`, `cut` counting
 * the strings shortened. Plain objects and arrays are copied, never changed in
 * place; anything else (Dates, numbers) is left to JSON.stringify.
 */
function prepareForJson(value, { blobs = null, cutAt = null } = {}) {
  let cut = 0;
  const seen = new WeakSet();
  const walk = (v) => {
    if (typeof v === 'string') {
      if (cutAt !== null && v.length > cutAt) {
        cut++;
        return cutText(v, cutAt);
      }
      return v;
    }
    if (v === null || typeof v !== 'object') return v;
    if (isBinary(v)) return blobObject(v, blobs);
    if (typeof v.toJSON === 'function') return v;
    if (seen.has(v)) return v;
    seen.add(v);
    if (Array.isArray(v)) return v.map(walk);
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const outObj = {};
    for (const [k, inner] of Object.entries(v)) outObj[k] = walk(inner);
    return outObj;
  };
  return { value: walk(value), cut };
}

// ---------- the compact table ----------

/**
 * The largest of `start` and `measure(item)` over `items`, by a loop: a
 * spread (`Math.max(...rows)`) overflows the call stack past ~150k rows.
 */
function widest(start, items, measure) {
  let max = start;
  for (const item of items) {
    const n = measure(item);
    if (n > max) max = n;
  }
  return max;
}

function cellText(value, { full, blobs }) {
  let text;
  if (value === null || value === undefined) text = '';
  else if (isBinary(value)) {
    const b = blobObject(value, blobs).blob;
    text = b.base64 !== undefined ? b.base64 : b.hex !== undefined ? b.hex : `<blob ${b.bytes} bytes>`;
    // The bytes were asked for; they are never cut.
    if (blobs) return text.replace(/\s+/g, ' ');
  } else if (value instanceof Date) text = value.toISOString();
  else if (typeof value === 'object') text = JSON.stringify(value);
  else text = String(value);
  text = text.replace(/\r?\n/g, ' ');
  return full ? text : cutText(text, CELL_LIMIT);
}

/**
 * Rows as an aligned table: a header, a rule, one line per row. No index
 * column and no quotes. `columns` picks and orders the columns (default: every
 * key of every row, in order of first appearance).
 */
function formatTable(rows, { columns = null, full = false, blobs = null } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  let cols = columns;
  if (!cols) {
    cols = [];
    for (const row of list) {
      if (row && typeof row === 'object') {
        for (const k of Object.keys(row)) if (!cols.includes(k)) cols.push(k);
      }
    }
  }
  if (!cols.length) return '';
  const cells = list.map((row) => cols.map((c) => cellText(row == null ? null : row[c], { full, blobs })));
  const widths = cols.map((c, i) => widest(c.length, cells, (r) => r[i].length));
  const fmt = (parts) => parts.map((p, i) => (i === parts.length - 1 ? p : p.padEnd(widths[i]))).join('  ').trimEnd();
  const lines = [fmt(cols), fmt(widths.map((w) => '-'.repeat(w)))];
  for (const r of cells) lines.push(fmt(r));
  return lines.join('\n');
}

// ---------- the sink ----------

/**
 * @param {object} [opts]
 * @param {boolean} [opts.json]     print the envelope; text goes to stderr
 * @param {boolean} [opts.quiet]    no notes or progress
 * @param {boolean} [opts.full]     no truncation
 * @param {'base64'|'hex'|null} [opts.blobs]
 * @param {boolean} [opts.noInput]  never ask a question (lib/cli/input.js reads it)
 * @param {boolean} [opts.stdinReserved]  stdin carries something else (the MCP
 *                                  protocol): no command may read it
 * @param {NodeJS.WriteStream} [opts.stdout]
 * @param {NodeJS.WriteStream} [opts.stderr]
 */
function createOutput({ json = false, quiet = false, full = false, blobs = null, noInput = false, stdinReserved = false, stdout = null, stderr = null } = {}) {
  const outStream = () => stdout || process.stdout;
  const errStream = () => stderr || process.stderr;
  // Text lines go through console.log / console.error unless a stream was
  // given, so a test that watches the console still sees a command's text.
  const toOut = (text) => {
    if (stdout) stdout.write(text + '\n');
    else console.log(text);
  };
  const toErr = (text) => {
    if (stderr) stderr.write(text + '\n');
    else if (!stderrClosed) console.error(text);
  };
  const warnings = [];

  const sink = {
    json: Boolean(json),
    streamed: false,
    quiet: Boolean(quiet),
    full: Boolean(full),
    blobs: blobs || null,
    noInput: Boolean(noInput),
    stdinReserved: Boolean(stdinReserved),
    warnings,

    line(...parts) {
      // Under --json the result is the envelope's data; its text form is
      // not printed anywhere.
      if (sink.json) return;
      toOut(util.format(...parts));
    },

    write(text) {
      if (sink.json) return;
      outStream().write(text);
    },

    /** A question to the person (no newline): stdout, or stderr under --json. */
    prompt(text) {
      (sink.json ? errStream() : outStream()).write(String(text));
    },

    note(...parts) {
      if (sink.quiet) return;
      toErr(util.format(...parts));
    },

    errorLine(...parts) {
      toErr(util.format(...parts));
    },

    warn(code, message, { text = null, always = false } = {}) {
      warnings.push({ code, message });
      // always: a warning about a risk the person is taking now (overriding a
      // live lock) reaches stderr even under --json and --quiet.
      if (always) {
        toErr(text || `Warning: ${message}`);
        return;
      }
      // text: false records the warning for the envelope only (a case text
      // mode already reports in its own words, or does not report at all).
      if (sink.json || sink.quiet || text === false) return;
      toErr(text !== null ? text : `Warning: ${message}`);
    },

    /** One NDJSON item on stdout: a `stream` command under --json (logs -f). */
    streamItem(item) {
      sink.streamed = true;
      writeStreamItem(item, outStream());
    },

    progress(text) {
      if (sink.quiet) return;
      const s = errStream();
      if (!s.isTTY) return;
      s.write(text);
    },

    table(rows, opts = {}) {
      const text = formatTable(rows, { full: sink.full, blobs: sink.blobs, ...opts });
      if (text) sink.line(text);
    },

    /** Colour escapes for 'stdout' or 'stderr'; empty under --json. */
    palette(which = 'stdout') {
      return colour.palette(which === 'stderr' ? errStream() : outStream());
    },

    /**
     * Copy a readable stream (a file's content) to stdout with backpressure:
     * reading pauses while stdout's buffer is full and resumes on `drain`, so
     * a large file is never held in memory. Resolves at the end, or when a
     * reader closes stdout early. Nothing under --json.
     */
    streamFrom(readable) {
      return new Promise((resolve, reject) => {
        const dest = outStream();
        const watchesStdout = dest === process.stdout;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const stop = () => {
          readable.destroy();
          finish();
        };
        if (sink.json || (watchesStdout && pipeClosed)) {
          stop();
          return;
        }
        readable.on('data', (chunk) => {
          if (watchesStdout && pipeClosed) {
            stop();
            return;
          }
          if (!dest.write(chunk)) {
            readable.pause();
            dest.once('drain', () => readable.resume());
          }
        });
        readable.on('end', finish);
        readable.on('error', (err) => {
          if (!done) {
            done = true;
            reject(err);
          }
        });
        if (watchesStdout) onPipeClosed(stop);
      });
    },

    /** Raw bytes to stdout (a file's content, a script); nothing under --json. */
    bytes(buf) {
      if (sink.json) return;
      outStream().write(buf);
    },
  };
  return sink;
}

// ---------- a reader that went away ----------

/**
 * When whoever reads our stdout or stderr closes it early (`quilltap … |
 * head -1`), the next write fails with EPIPE. That is not the command's
 * failure: output stops, the command finishes, and the process exits with
 * the status the command earned, without a stack trace (as `ls | head`
 * does). Any other write error still surfaces. `console.*` already ignores
 * write errors; these listeners cover the direct writes (the envelope, raw
 * bytes, NDJSON) and tell bin/quilltap.js, which owns the exit.
 */
let pipeClosed = false;
let stderrClosed = false;
const pipeClosedListeners = [];
const guarded = new WeakSet();

/**
 * The listener a copy of this module put on a stream, kept on the stream
 * itself. A stream outlives the module when the module is loaded again in the
 * same process (Jest's resetModules and isolateModules do that hundreds of
 * times in one worker), and a WeakSet of this copy's own cannot see what an
 * earlier copy added: each load stacked another error listener on the real
 * process.stdout and process.stderr until Node warned of a leak. A new copy
 * takes the stream over instead, so a stream never carries more than one.
 */
const GUARD_LISTENER = Symbol.for('quilltap.cli.output.streamGuard');

/**
 * The codes a write gets when the reader has gone. EPIPE for a pipe; on
 * macOS a child's stdio is a Unix socket, and a write racing the reader's
 * close can fail with ENOTCONN instead (#644).
 */
const READER_GONE_CODES = new Set(['EPIPE', 'ENOTCONN']);

/**
 * The error listener for one stream. A reader-gone error on stdout ends the
 * output (and, once the command finishes, the process); on stderr it only
 * stops the writes to stderr. Anything else is thrown.
 */
function streamErrorListener(stream, isStdout) {
  return (err) => {
    if (!err || !READER_GONE_CODES.has(err.code)) throw err;
    if (!isStdout) {
      stderrClosed = true;
      return;
    }
    if (!pipeClosed) {
      pipeClosed = true;
      for (const fn of pipeClosedListeners.splice(0)) fn();
    }
  };
}

/**
 * Listen for EPIPE on the process's own streams (once per stream). The
 * first stream given is treated as stdout, the second as stderr.
 */
function guardProcessStreams(streams = [process.stdout, process.stderr]) {
  streams.forEach((stream, i) => {
    if (stream && typeof stream.on === 'function' && !guarded.has(stream)) {
      guarded.add(stream);
      const previous = stream[GUARD_LISTENER];
      if (previous && typeof stream.removeListener === 'function') {
        stream.removeListener('error', previous);
      }
      const listener = streamErrorListener(stream, i === 0);
      stream[GUARD_LISTENER] = listener;
      stream.on('error', listener);
    }
  });
}

/** Whether a reader closed stdout early. */
function isPipeClosed() {
  return pipeClosed;
}

/** Whether a reader closed stderr early (stderr writes then stop). */
function isStderrClosed() {
  return stderrClosed;
}

/** Call `fn` (once) when a reader closes stdout early; at once if one has. */
function onPipeClosed(fn) {
  if (pipeClosed) fn();
  else pipeClosedListeners.push(fn);
}

guardProcessStreams();

let currentSink = null;

/** The sink of this run; a plain text sink when none was installed. */
function out() {
  if (!currentSink) currentSink = createOutput();
  return currentSink;
}

/** Install `sink` as this run's sink (the dispatcher; tests). Returns it. */
function setCurrent(sink) {
  currentSink = sink;
  return sink;
}

/** Forget the installed sink (tests). */
function resetCurrent() {
  currentSink = null;
}

// ---------- the envelope ----------

/** The instance part of the envelope: `{ name, source }`, or null. */
function instanceField(resolved) {
  if (!resolved) return null;
  return { name: resolved.instanceName || null, source: resolved.source || null };
}

/**
 * Build the success envelope for `value` (a CommandResult or bare data).
 * Under a page, long strings are cut (unless `full`) and a TRUNCATED_TEXT
 * warning counts them.
 */
function successEnvelope({ command, instance, value, warnings = [], full = false, blobs = null }) {
  const res = isResult(value) ? value : result(value);
  const cutAt = res.page && !full ? LIST_TEXT_LIMIT : null;
  const prepared = prepareForJson(res.data, { blobs, cutAt });
  const allWarnings = [...warnings];
  if (prepared.cut > 0) {
    allWarnings.push({
      code: 'TRUNCATED_TEXT',
      message: `${prepared.cut} text field${prepared.cut === 1 ? ' was' : 's were'} cut at ${LIST_TEXT_LIMIT} characters; pass --full for the whole text.`,
    });
  }
  const env = { ok: true, command, instance: instanceField(instance), data: prepared.value };
  if (res.page) env.page = res.page;
  env.warnings = allWarnings;
  return env;
}

/** The error envelope for a CliError. */
function errorEnvelope({ command, instance, error, warnings = [], blobs = null }) {
  const e = { code: error.code, message: error.message };
  if (error.hint) e.hint = error.hint;
  if (error.candidates && error.candidates.length) e.candidates = error.candidates;
  if (error.details !== undefined) e.details = prepareForJson(error.details, { blobs }).value;
  return { ok: false, command: command || null, instance: instanceField(instance), error: e, warnings };
}

/** Write one envelope to stdout. The only JSON writer of a result. */
function writeEnvelope(env, stream = process.stdout) {
  if (pipeClosed && stream === process.stdout) return;
  stream.write(JSON.stringify(env, null, 2) + '\n');
}

/** One NDJSON line (a `stream: true` command under --json, such as logs -f). */
function writeStreamItem(item, stream = process.stdout) {
  if (pipeClosed && stream === process.stdout) return;
  stream.write(JSON.stringify(prepareForJson(item).value) + '\n');
}

// ---------- the MCP protocol stream ----------

/**
 * Hand stdout to a line protocol (`quilltap mcp`, lib/cli/mcp-server.js): the
 * returned `send(message)` writes one JSON message and a newline to `stream`,
 * and is from then on the only thing that reaches it. Anything else written
 * to `stream` (a stray `console.log`, a library's notice, a command's text)
 * goes to `divert` (stderr) instead, so it can never be read as a protocol
 * message. `release()` gives the stream back. `send` returns false, writing
 * nothing, once a reader has closed stdout.
 */
function claimForProtocol(stream = process.stdout, divert = process.stderr) {
  const own = Object.prototype.hasOwnProperty.call(stream, 'write');
  const original = stream.write;
  const write = original.bind(stream);
  stream.write = (chunk, encoding, cb) => divert.write(chunk, encoding, cb);
  let released = false;
  return {
    send(message) {
      if (released || (pipeClosed && stream === process.stdout)) return false;
      write(JSON.stringify(message) + '\n');
      return true;
    },
    release() {
      if (released) return;
      released = true;
      if (own) stream.write = original;
      else delete stream.write;
    },
  };
}

/** An error in text mode: `Error: …` and `Hint: …` on stderr. */
function writeErrorText(error, sink = out()) {
  sink.errorLine(`Error: ${error.message}`);
  if (error.hint) sink.errorLine(`Hint: ${error.hint}`);
}

module.exports = {
  guardProcessStreams,
  isPipeClosed,
  isStderrClosed,
  onPipeClosed,
  LIST_TEXT_LIMIT,
  CELL_LIMIT,
  DEFAULT_LIMIT,
  CommandResult,
  result,
  isResult,
  makePage,
  listBounds,
  pageOf,
  cutText,
  prepareForJson,
  formatTable,
  widest,
  createOutput,
  out,
  setCurrent,
  resetCurrent,
  instanceField,
  successEnvelope,
  errorEnvelope,
  writeEnvelope,
  writeStreamItem,
  writeErrorText,
  claimForProtocol,
};
