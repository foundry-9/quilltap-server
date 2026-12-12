'use strict';

/**
 * The CLI's one door for questions to a person (spec 4.17 CLI surface, §5.5).
 *
 * Under --no-input (on by itself whenever stdin is not a terminal, and in
 * `mcp`), a question that needs an answer is never asked: it fails with
 * INPUT_REQUIRED (exit 2) and says what to pass instead. The sink carries the
 * setting (`out().noInput`, set by the dispatcher).
 *
 *   requireInput(what, hint)  throw INPUT_REQUIRED when no question may be asked
 *   requireStdin(what, hint)  throw INPUT_REQUIRED when stdin is not the
 *                             command's to read (`quilltap mcp`, whose stdin
 *                             is the protocol)
 *   requireHostFileAccess(what, hint)  throw INPUT_REQUIRED when a command
 *                             may not open a local file the caller names
 *                             (`quilltap mcp`)
 *   askLine(question)         one line of input ('' on end of input)
 *   askYesNo(question)        true for y/yes, false for anything else
 *
 * Hidden passphrase entry is `promptPassphrase` in lib/db-helpers.js, which
 * asks `requireInput` first.
 */

const readline = require('readline');
const { out } = require('./output');
const { CliError } = require('./errors');

/** Throw INPUT_REQUIRED when questions are off; `what` names what was needed. */
function requireInput(what, hint = null) {
  if (!out().noInput) return;
  throw new CliError(
    'INPUT_REQUIRED',
    `${what} needs an answer, and this run asks no questions (--no-input, or stdin is not a terminal).`,
    { hint: hint || 'Run it on a terminal, or pass on the command line what it would have asked for.' },
  );
}

/**
 * Throw INPUT_REQUIRED when stdin carries something other than the command's
 * input (`out().stdinReserved`: the MCP protocol). A command that reads its
 * content from stdin asks this first.
 */
function requireStdin(what, hint = null) {
  if (!out().stdinReserved) return;
  throw new CliError(
    'INPUT_REQUIRED',
    `${what} cannot come from stdin here: stdin carries the MCP protocol.`,
    { hint: hint || 'Pass it some other way (a file argument).' },
  );
}

/**
 * Throw INPUT_REQUIRED when the run may not open a local file the caller
 * named (`out().stdinReserved`: `quilltap mcp`, whose tools act only on the
 * pinned instance). A command that reads a caller-named local file asks this
 * first, before it looks at the path at all.
 */
function requireHostFileAccess(what, hint = null) {
  if (!out().stdinReserved) return;
  throw new CliError(
    'INPUT_REQUIRED',
    `${what} cannot be read here: quilltap mcp opens no local file a caller names.`,
    { hint: hint || 'Pass the content itself.' },
  );
}

/** One line from stdin, after `question` (stdout, or stderr under --json). */
function askLine(question, { what = null, hint = null } = {}) {
  requireInput(what || `The question "${String(question).trim()}"`, hint);
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: out().json ? process.stderr : process.stdout });
    let answered = false;
    // A stdin that closes (end of input) never answers: an empty answer, so
    // the caller's default (no) applies.
    rl.on('close', () => {
      if (!answered) {
        answered = true;
        resolve('');
      }
    });
    rl.question(String(question), (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
  });
}

/** A yes/no question whose default is no. */
async function askYesNo(question, opts) {
  const answer = (await askLine(`${question} [y/N] `, opts)).trim().toLowerCase();
  return answer === 'y' || answer === 'yes';
}

module.exports = { requireInput, requireStdin, requireHostFileAccess, askLine, askYesNo };
