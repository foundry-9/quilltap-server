'use strict';

const path = require('path');
const fs = require('fs');
const { printDefaultInstanceHint } = require('./db-helpers');
const { out } = require('./cli/output');
const { CliUsageError } = require('./cli/errors');

const { palette, colourEnabled } = require('./cli/colour');

// Escapes for stdout; each is empty when stdout may not carry colour.
const C = palette(process.stdout);

const VALID_STREAMS = new Set(['combined', 'error', 'stdout', 'stderr', 'startup']);

function isTty() {
  return colourEnabled(process.stdout);
}

function colorize(text, color) {
  if (!isTty()) return text;
  return `${color}${text}${C.reset}`;
}

/**
 * Extract the level from a log line (JSON).
 * Returns one of: error, warn, info, debug, trace, or null if unparseable.
 */
function extractLogLevel(line) {
  try {
    const obj = JSON.parse(line);
    return obj.level || null;
  } catch {
    return null;
  }
}

/**
 * Color a log line based on its level. Timestamps are dimmed;
 * the full line is colored by level.
 */
function colorizeLogLine(line) {
  if (!isTty()) return line;

  const level = extractLogLevel(line);
  let color = C.reset;

  switch (level) {
    case 'error':
      color = C.red;
      break;
    case 'warn':
      color = C.yellow;
      break;
    case 'info':
      color = C.blue;
      break;
    case 'debug':
      color = C.gray;
      break;
    default:
      // For unparseable or unknown levels, try substring matching
      if (line.includes('"level":"error"')) color = C.red;
      else if (line.includes('"level":"warn"')) color = C.yellow;
      else if (line.includes('"level":"info"')) color = C.blue;
      else if (line.includes('"level":"debug"')) color = C.gray;
      break;
  }

  return `${color}${line}${C.reset}`;
}

const DEFAULT_TAIL = 100;

/**
 * Parse a --tail value. 0 is a real answer (the whole file), so only a value
 * that is not a non-negative integer falls back to the default (issue #361).
 */
function parseTail(value) {
  const n = parseInt(value, 10);
  return Number.isNaN(n) || n < 0 ? DEFAULT_TAIL : n;
}

/**
 * The options logs reads, from what the parser read (`input.flags`).
 */
function options(input) {
  const f = input.flags;
  return {
    stream: f.stream !== undefined ? f.stream : 'combined',
    tail: f.tail !== undefined ? parseTail(f.tail) : DEFAULT_TAIL,
    follow: Boolean(f.follow),
    grep: f.grep !== undefined ? f.grep : '',
  };
}

/**
 * Resolve the logs directory from the data dir.
 * dataDir is the path to <instance>/data, so logs are <instance>/logs
 */
function getLogsDir(dataDir) {
  return path.join(path.dirname(dataDir), 'logs');
}

/**
 * Map stream names to file names.
 */
function streamToFilename(stream) {
  switch (stream) {
    case 'combined':
      return 'combined.log';
    case 'error':
      return 'error.log';
    case 'stdout':
      return 'quilltap-stdout.log';
    case 'stderr':
      return 'quilltap-stderr.log';
    case 'startup':
      return 'startup.log';
    default:
      return null;
  }
}

/**
 * Every non-empty line of a file, or [] when it does not exist.
 */
function readLines(filePath) {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const content = fs.readFileSync(filePath, 'utf-8');
  return content.split('\n').filter(line => line.length > 0);
}

/**
 * The last N lines; all of them when N is 0.
 */
function takeTail(lines, n) {
  if (n === 0) {
    return lines;
  }
  return lines.slice(Math.max(0, lines.length - n));
}

/**
 * The --grep pattern as a RegExp, or null when there is none. An invalid
 * pattern is a usage error (BAD_VALUE, exit 2).
 */
function compilePattern(pattern) {
  if (!pattern) return null;
  try {
    return new RegExp(pattern);
  } catch (e) {
    throw new CliUsageError('BAD_VALUE', `Invalid grep pattern: ${e.message}`);
  }
}

/**
 * Filter lines by a grep pattern (a RegExp from compilePattern, or null).
 */
function filterLines(lines, re) {
  if (!re) return lines;
  return lines.filter(line => re.test(line));
}

/**
 * One line as JSON data: the parsed log object when the line is a JSON
 * object, else `{ raw: line }`. With more than one stream, the item also
 * names its stream (the text prefix `[stream]`).
 */
function lineItem(line, stream = null) {
  let item = null;
  try {
    const parsed = JSON.parse(line);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) item = parsed;
  } catch {
    item = null;
  }
  if (!item) item = { raw: line };
  return stream ? { ...item, stream } : item;
}

/**
 * Print lines to stdout, optionally with a stream prefix. Under --json
 * nothing is printed. Returns the lines as data items.
 */
function printLines(lines, prefix = null) {
  const o = out();
  for (const line of lines) {
    if (o.json) continue;
    const output = prefix ? `[${prefix}] ${line}` : line;
    o.line(colorizeLogLine(output));
  }
  return lines.map((line) => lineItem(line, prefix));
}

/**
 * Follow mode's output: text lines as in printLines, or under --json one
 * NDJSON item per line (no envelope).
 */
function emitFollowLines(lines, prefix = null) {
  const o = out();
  if (!o.json) {
    printLines(lines, prefix);
    return;
  }
  for (const line of lines) o.streamItem(lineItem(line, prefix));
}

/**
 * Follow a log file (or multiple files) as new lines arrive.
 * Handles file rotation: re-opens on inode change or size reduction.
 */
async function followLogs(logsDir, streams, grepRe) {
  const filePaths = {};
  const fileState = {};
  let lastOutputTime = Date.now();

  // Initialize file tracking
  for (const stream of streams) {
    const filename = streamToFilename(stream);
    if (!filename) {
      throw new CliUsageError('BAD_VALUE', `Invalid stream: ${stream}`);
    }

    const filePath = path.join(logsDir, filename);
    filePaths[stream] = filePath;

    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      fileState[stream] = {
        ino: stat.ino,
        size: stat.size,
        position: stat.size,
      };
    } else {
      fileState[stream] = {
        ino: null,
        size: 0,
        position: 0,
      };
    }
  }

  const watchDir = logsDir;
  const watcher = fs.watch(watchDir, { persistent: true }, (eventType, filename) => {
    // On any event, check each tracked file for changes
    for (const stream of streams) {
      const filePath = filePaths[stream];
      const logFilename = path.basename(filePath);

      // Check if this event is about our file or a rotation of it
      if (!filename || filename === logFilename || filename.startsWith(logFilename.replace('.log', '.'))) {
        try {
          if (fs.existsSync(filePath)) {
            const stat = fs.statSync(filePath);
            const state = fileState[stream];

            // Detect rotation: inode changed or size decreased
            if (state.ino !== null && (stat.ino !== state.ino || stat.size < state.position)) {
              state.ino = stat.ino;
              state.size = stat.size;
              state.position = 0; // Reset position on rotation
              return;
            }

            // If file exists and has grown, read new content
            if (stat.size > state.position) {
              state.ino = stat.ino;
              state.size = stat.size;

              const fd = fs.openSync(filePath, 'r');
              const buffer = Buffer.alloc(state.size - state.position);
              fs.readSync(fd, buffer, 0, buffer.length, state.position);
              fs.closeSync(fd);

              const newContent = buffer.toString('utf-8');
              const newLines = newContent.split('\n').filter(line => line.length > 0);

              let linesToPrint = filterLines(newLines, grepRe);
              const streamPrefix = streams.length > 1 ? stream : null;

              emitFollowLines(linesToPrint, streamPrefix);

              state.position = stat.size;
              lastOutputTime = Date.now();
            }
          } else if (fileState[stream].ino !== null) {
            // File was deleted; reset state
            fileState[stream] = { ino: null, size: 0, position: 0 };
          }
        } catch (e) {
          // Ignore transient errors (file locked, etc.)
        }
      }
    }
  });

  // Keep the watcher alive indefinitely
  await new Promise(() => {
    // This never resolves; the user must Ctrl+C to exit
  });
}

/**
 * Main entry point for the logs command.
 *
 * `data` (without -f): the printed lines, each the parsed log object when the
 * line is JSON, else `{ raw: line }` (plus `stream` when several streams were
 * read). With -f and --json, one NDJSON item per line and no envelope.
 */
async function logs(input, ctx) {
  const flags = options(input);
  const o = out();

  const { dataDir, usedPlatformDefault } = ctx.instance();

  if (usedPlatformDefault) {
    printDefaultInstanceHint();
  }

  const logsDir = getLogsDir(dataDir);

  // Parse stream argument (comma-separated)
  const streamList = flags.stream
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0);

  // Validate streams
  for (const stream of streamList) {
    if (!VALID_STREAMS.has(stream)) {
      throw new CliUsageError('BAD_VALUE', `Invalid stream: ${stream}. Valid values: ${Array.from(VALID_STREAMS).join(', ')}`);
    }
  }

  if (streamList.length === 0) {
    throw new CliUsageError('BAD_VALUE', 'No streams specified.');
  }

  const grepRe = compilePattern(flags.grep);

  // Follow mode
  if (flags.follow) {
    await followLogs(logsDir, streamList, grepRe);
    return null;
  }

  // Print mode (tail)
  const items = [];

  for (const stream of streamList) {
    const filename = streamToFilename(stream);
    const filePath = path.join(logsDir, filename);

    // Filter first, then tail: --grep searches the whole file, and --tail
    // keeps the last N matches (#496).
    const filtered = takeTail(filterLines(readLines(filePath), grepRe), flags.tail);

    const streamPrefix = streamList.length > 1 ? stream : null;
    for (const item of printLines(filtered, streamPrefix)) items.push(item);
  }

  if (items.length === 0 && flags.tail > 0 && !o.json) {
    o.note('No matching log entries.');
  }
  return items;
}

module.exports = {
  handlers: { logs },
  options,
};
