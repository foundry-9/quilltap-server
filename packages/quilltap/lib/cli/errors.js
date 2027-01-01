'use strict';

/**
 * The CLI's errors and its one exit-code table (spec 4.17 CLI surface, §5.4).
 *
 * A command that fails throws a `CliError(code, message, { hint, candidates,
 * details })`. `code` names the case; the table below turns it into the exit
 * status, and `lib/cli/output.js` prints it (`Error: …` and `Hint: …` on
 * stderr, or the error envelope on stdout under `--json`). Nothing else in
 * `lib/` picks an exit status or calls `process.exit`.
 *
 *   0  ok, including an explicit --dry-run
 *   1  unexpected error, database or server failure
 *   2  usage: the command line itself is wrong
 *   3  not found
 *   4  ambiguous; the candidates are in the error
 *   5  the instance lock is held
 *   6  the server is needed and unavailable, or the wrong one answered
 *   7  conflict
 *   8  problems found (an integrity check, a validation)
 */

const EXIT_TABLE = Object.freeze([
  { exit: 0, meaning: 'ok, including an explicit --dry-run', codes: [] },
  { exit: 1, meaning: 'unexpected error, database or server failure', codes: ['ERROR', 'SQL_ERROR', 'DB_OPEN_FAILED', 'SERVER_ERROR'] },
  {
    exit: 2,
    meaning: 'usage: the command line is wrong',
    codes: [
      'UNKNOWN_COMMAND', 'UNKNOWN_FLAG', 'BAD_VALUE', 'MISSING_ARGUMENT', 'MISSING_VALUE',
      'UNEXPECTED_ARGUMENT', 'FLAG_POSITION', 'FLAG_CONFLICT', 'READ_ONLY', 'WRITE_REQUIRED',
      'INPUT_REQUIRED', 'BAD_REQUEST', 'NOT_AVAILABLE',
    ],
  },
  { exit: 3, meaning: 'not found', codes: ['NOT_FOUND'] },
  { exit: 4, meaning: 'ambiguous; the candidates are in the error', codes: ['AMBIGUOUS'] },
  { exit: 5, meaning: 'the instance lock is held', codes: ['LOCKED'] },
  { exit: 6, meaning: 'the server is needed and unavailable, or the wrong one answered', codes: ['SERVER_NOT_RUNNING', 'SERVER_UNREACHABLE', 'WRONG_INSTANCE', 'SERVER_LOCKED'] },
  { exit: 7, meaning: 'conflict', codes: ['DEST_EXISTS', 'SYNC_CONFLICT', 'CONFLICT', 'VERSION_TOO_OLD'] },
  { exit: 8, meaning: 'problems found', codes: ['PROBLEMS_FOUND'] },
]);

const EXIT_BY_CODE = Object.freeze(Object.fromEntries(
  EXIT_TABLE.flatMap((row) => row.codes.map((code) => [code, row.exit])),
));

const USAGE_EXIT = 2;

/** The exit status for an error code; an unknown code is an unexpected error (1). */
function exitFor(code) {
  return Object.prototype.hasOwnProperty.call(EXIT_BY_CODE, code) ? EXIT_BY_CODE[code] : 1;
}

class CliError extends Error {
  /**
   * @param {string} code      a code from EXIT_TABLE
   * @param {string} message   one sentence, said to a person
   * @param {{ hint?: string|null, candidates?: Array, details?: * }} [extra]
   *   `hint` is one line of advice; `candidates` the matches of an AMBIGUOUS
   *   lookup; `details` anything a script needs to act on (a problem report, a
   *   server's answer).
   */
  constructor(code, message, { hint = null, candidates = [], details = undefined } = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.hint = hint;
    this.candidates = candidates;
    this.details = details;
    this.exitCode = exitFor(code);
    this.usage = this.exitCode === USAGE_EXIT;
  }
}

/** A mistake in the command line itself (exit 2). */
class CliUsageError extends CliError {
  constructor(code, message, extra) {
    super(code, message, extra);
    this.name = 'CliUsageError';
    this.exitCode = USAGE_EXIT;
    this.usage = true;
  }
}

/**
 * The error code for a server's HTTP status: 400 is a bad request (2), 404
 * not found (3), 409 a conflict (7), 423 the lock (5), 5xx a server failure
 * (1). Anything else is ERROR (1).
 */
function codeForHttpStatus(status) {
  if (status === 400) return 'BAD_REQUEST';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 423) return 'LOCKED';
  if (status >= 500) return 'SERVER_ERROR';
  return 'ERROR';
}

/**
 * Any thrown value as a CliError. A CliError passes through; anything else is
 * an unexpected error (ERROR, exit 1) carrying its message.
 */
function toCliError(err) {
  if (err instanceof CliError) return err;
  const message = err && err.message ? err.message : String(err);
  return new CliError('ERROR', message);
}

module.exports = {
  CliError,
  CliUsageError,
  EXIT_TABLE,
  USAGE_EXIT,
  exitFor,
  codeForHttpStatus,
  toCliError,
};
