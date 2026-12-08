'use strict';

/**
 * What a command line may change, read from its catalogue entry (spec 4.17
 * CLI surface, §5.5). One answer for the dispatcher (the --read-only refusal,
 * the --write guard), `quilltap commands` and the tests.
 *
 *   read         changes nothing in the instance and writes no file
 *   write        changes data through a server route, or writes a file;
 *                refused by --read-only
 *   destructive  removes or overwrites stored data, rewrites a database file
 *                or forces a lock; needs --write, refused by --read-only
 *
 * An entry's `effect` is its class with no flags; `raises` lifts it when a
 * flag (or, spelled '<name>', an argument) is given. A guarded command is
 * one that needs --write: every destructive one, and the writes whose
 * `writeGuard` says so. An entry with `dynamicEffect` (`db sql`) learns its
 * class only when it has read its input, and guards itself.
 */

const { CLASS_RANK } = require('./catalogue');

const BY_RANK = Object.keys(CLASS_RANK).sort((a, b) => CLASS_RANK[a] - CLASS_RANK[b]);

/** Whether a `raises` key is present on the line: a flag, or '<arg>' an argument. */
function present(entry, key, input) {
  if (key.startsWith('<') && key.endsWith('>')) {
    const name = key.slice(1, -1);
    const index = (entry.args || []).findIndex((a) => a.name === name);
    return index !== -1 && input.args[index] !== undefined;
  }
  const value = input.flags[key];
  return value !== undefined && value !== false;
}

/** The class of `entry` run with `input` ({ args, flags }). */
function effectOf(entry, input) {
  let rank = CLASS_RANK[entry.effect] || 0;
  for (const [key, cls] of Object.entries(entry.raises || {})) {
    if (present(entry, key, input)) rank = Math.max(rank, CLASS_RANK[cls]);
  }
  return BY_RANK[rank];
}

/** Whether `entry` run with `input` needs --write before it changes anything. */
function isGuarded(entry, input) {
  if (entry.dynamicEffect) return false;
  if (effectOf(entry, input) === 'destructive') return true;
  if (entry.writeGuard === true) return true;
  if (typeof entry.writeGuard === 'string') return present(entry, entry.writeGuard, input);
  return false;
}

/** Whether QUILLTAP_READONLY asks for read-only mode: set, and not 0 or false. */
function readOnlyFromEnvironment(env = process.env) {
  const v = String(env.QUILLTAP_READONLY || '').trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false' && v !== 'no';
}

module.exports = { effectOf, isGuarded, readOnlyFromEnvironment };
