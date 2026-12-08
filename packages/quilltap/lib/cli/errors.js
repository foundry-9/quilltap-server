'use strict';

/**
 * The CLI's usage errors. A usage error is a mistake in the command line
 * itself (an unknown command or flag, a flag in the wrong place, a bad value,
 * a word the command does not take). It exits 2, so a script can tell a typo
 * from a failure (spec 4.17 CLI surface, decision 2).
 *
 * `code` names the case: UNKNOWN_COMMAND, UNKNOWN_FLAG, FLAG_POSITION,
 * BAD_VALUE, MISSING_VALUE, UNEXPECTED_ARGUMENT, FLAG_CONFLICT (two things that
 * cannot go together). `hint` is one line of advice.
 */

const USAGE_EXIT = 2;

class CliUsageError extends Error {
  constructor(code, message, { hint = null, candidates = [] } = {}) {
    super(message);
    this.name = 'CliUsageError';
    this.code = code;
    this.hint = hint;
    this.candidates = candidates;
    this.exitCode = USAGE_EXIT;
    this.usage = true;
  }
}

module.exports = { CliUsageError, USAGE_EXIT };
