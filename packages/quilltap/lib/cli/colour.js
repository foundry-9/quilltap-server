'use strict';

/**
 * The one place the CLI decides whether to colour its output, and the only
 * file that spells an ANSI escape.
 *
 * Colour is on for a stream only when all three hold:
 *   - the stream is a terminal (`isTTY`), so a pipe, a file or a service log
 *     gets plain text;
 *   - `NO_COLOR` is unset or empty (https://no-color.org);
 *   - `--no-color` was not given. bin/quilltap.js takes that flag off the line
 *     before any command parses it, and calls `disableColour()`.
 *
 * Callers take a palette for the stream they write to and use its fields
 * (`C.red`, `C.reset`, ...) where they used to write escape constants. A field
 * is the escape when colour is on for that stream and an empty string when it
 * is off, so a template such as `${C.green}done${C.reset}` needs no branch.
 */

const CODES = Object.freeze({
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
});

/** The flag that turns colour off for the whole run. */
const NO_COLOR_FLAG = '--no-color';

let disabledByFlag = false;

/** Turn colour off for the rest of this process (`--no-color`). */
function disableColour() {
  disabledByFlag = true;
}

/** Undo `disableColour()`. Tests only. */
function resetColourForTests() {
  disabledByFlag = false;
}

/** Whether `stream` is a terminal. */
function isTTY(stream = process.stdout) {
  return Boolean(stream && stream.isTTY);
}

/** `NO_COLOR` counts when it is present and not empty, as no-color.org says. */
function noColorEnv(env = process.env) {
  return typeof env.NO_COLOR === 'string' && env.NO_COLOR !== '';
}

/** Whether output written to `stream` may carry colour. */
function colourEnabled(stream = process.stdout, env = process.env) {
  if (disabledByFlag) return false;
  if (noColorEnv(env)) return false;
  return isTTY(stream);
}

/**
 * Escapes for `stream`, decided at each use rather than once at load time, so
 * a module that takes its palette when it is first required still honours a
 * `--no-color` or `NO_COLOR` seen later.
 */
function palette(stream = process.stdout) {
  const p = {};
  for (const name of Object.keys(CODES)) {
    Object.defineProperty(p, name, {
      enumerable: true,
      get: () => (colourEnabled(stream) ? CODES[name] : ''),
    });
  }
  return Object.freeze(p);
}

/** Wrap `text` in `code` (a CODES name) when `stream` may carry colour. */
function paint(text, name, stream = process.stdout) {
  if (!colourEnabled(stream)) return String(text);
  return `${CODES[name]}${text}${CODES.reset}`;
}

/** Remove every SGR escape from `text` (for width arithmetic). */
function stripAnsi(text) {
  return String(text).replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * Take `--no-color` off an argument list. Returns the remaining arguments and
 * whether the flag was there. Everything after a bare `--` is left alone.
 */
function extractNoColorFlag(args) {
  const rest = [];
  let found = false;
  let passthrough = false;
  for (const a of args) {
    if (!passthrough && a === '--') passthrough = true;
    if (!passthrough && a === NO_COLOR_FLAG) {
      found = true;
      continue;
    }
    rest.push(a);
  }
  return { args: rest, noColor: found };
}

module.exports = {
  CODES,
  NO_COLOR_FLAG,
  disableColour,
  resetColourForTests,
  isTTY,
  noColorEnv,
  colourEnabled,
  palette,
  paint,
  stripAnsi,
  extractNoColorFlag,
};
