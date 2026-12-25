'use strict';

/**
 * The instance lock commands: `lock status`, `lock clean` and `lock override`.
 */

const fs = require('fs');
const path = require('path');
const { out } = require('./cli/output');
const { CliError } = require('./cli/errors');

// The lock is read and judged in ../lib/lock-helpers.js. `assessLock` there is
// the one predicate for "is this lock held", shared with the commands that
// write (`db sql`, `db repl --write`, `db optimize`, `instances restore-key`,
// `maintenance run`, each of which holds the lock while it runs); nothing in
// this file probes a PID or measures a heartbeat itself.
//
// The arms below word their output from the verdict it returns (`state`,
// `reason`) and the facts behind it (`alive`, `isNode`, `heartbeatFresh`,
// ...). In one case they are more cautious than its verdict: a fresh heartbeat
// over a dead PID recorded under our own hostname. The verdict there is stale
// — the server and the writers claim such a lock at once — but `lock status`
// shows it as ACTIVE by heartbeat and `lock clean` refuses to remove it
// until the heartbeat has aged out (lock-clean-refusal.test.ts pins that
// wording). `lock override` forces whatever the verdict, and words its
// warning from it.
const {
  HEARTBEAT_FRESH_MS,
  CORRUPT_LOCK_SETTLE_MS,
  assessLock,
  readLockRecord,
  removeLockUnderClaimMutex,
} = require('./lock-helpers');

/** The record's identity: the same holder, the same run, the same last beat. */
function sameLockRecord(a, b, { heartbeat }) {
  return Boolean(a && b) &&
    a.pid === b.pid &&
    a.startedAt === b.startedAt &&
    (!heartbeat || a.lastHeartbeat === b.lastHeartbeat);
}

/**
 * Remove the lock under the claim mutex the server takes when it claims one,
 * so a server starting at this moment cannot lose its fresh lock to us.
 * `stillRemovable` re-reads and re-judges the lock inside the mutex. Throws
 * LOCKED (exit 5) when the lock changed or another process is mid-claim, and
 * ERROR (exit 1) when the unlink fails.
 */
function removeLockExclusively(lockPath, finalRecord, stillRemovable, removedMessage) {
  let outcome;
  try {
    outcome = removeLockUnderClaimMutex(lockPath, finalRecord, stillRemovable);
  } catch (err) {
    throw new CliError('ERROR', `Failed to remove lock file: ${err.message}`);
  }
  if (outcome === 'removed') {
    say(removedMessage);
    return;
  }
  if (outcome === 'busy') {
    throw new CliError(
      'LOCKED',
      'Another process is claiming the lock right now, so it was left alone. Check `quilltap lock status` and try again.',
    );
  }
  throw new CliError(
    'LOCKED',
    'The lock changed while it was being removed (another process took or refreshed it), so it was left alone.',
    { hint: 'Check `quilltap lock status` and try again.' },
  );
}

/** A line of the text result; nothing under --json, where the data says it. */
function say(text) {
  if (!out().json) out().line(text);
}

/**
 * The address the lock says its server is bound to, as recorded, or null: a
 * server older than 5.0.1 and the CLI's own claims record none.
 */
function lockHost(lock) {
  return typeof lock.host === 'string' && lock.host ? lock.host : null;
}

/** The lock's recorded facts, as the JSON of the lock commands gives them. */
function lockFacts(lock) {
  return {
    pid: lock.pid,
    hostname: lock.hostname || null,
    environment: lock.environment || null,
    processTitle: lock.processTitle || null,
    startedAt: lock.startedAt || null,
    host: lockHost(lock),
    port: Number.isInteger(lock.port) ? lock.port : null,
    lastHeartbeat: lock.lastHeartbeat || null,
  };
}

/**
 * The freshness window in words, derived from the constant the check actually
 * uses — so the sentence `lock clean` prints cannot drift away from the
 * behaviour it describes.
 */
function describeFreshWindow() {
  const seconds = Math.round(HEARTBEAT_FRESH_MS / 1000);
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  const minutes = seconds / 60;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/**
 * The three lock commands, one of `opts.lockStatus`, `opts.lockClean`,
 * `opts.lockOverride`. Prints the text and returns the data for --json: the
 * lock's assessment for status, `{ lockPath, removed, ... }` for the two that
 * remove it. A refusal throws: LOCKED (exit 5) when the lock is held or
 * changing hands, ERROR (exit 1) when it cannot be read or removed.
 * `opts.guard` is the dispatcher's context: override is destructive, and asks
 * `confirmWrite` once it has shown what it would remove.
 */
async function handleLockCommand(dataDir, opts) {
  const lockPath = path.join(dataDir, 'quilltap.lock');
  const hostname = require('os').hostname();

  // Read lock file
  const read = readLockRecord(lockPath);
  if (read.state === 'corrupt') {
    if (opts.lockStatus) {
      say('Lock file exists but is corrupt or unreadable.');
      say(`  Path: ${lockPath}`);
    }
    // `lock clean` removes a corrupt lock: it is what the writers tell the
    // operator to run when they meet one.
    if (opts.lockClean) {
      // A file that could not be read at all (permissions, an I/O error) may be
      // a live holder's lock, so it is not ours to remove. Only a file that
      // was read and is not a lock record is a crash's leftover.
      if (read.error && read.error.code) {
        throw new CliError(
          'ERROR',
          `Lock file could not be read (${read.error.code}), so it will not be removed: ${lockPath}`,
          { hint: 'Fix what is stopping the read, or delete the file yourself once nothing is using the instance.' },
        );
      }
      // A file written moments ago may be a lock some process is still filling
      // in (the same grace the server gives before it claims one).
      let ageMs = Infinity;
      try { ageMs = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { /* gone, or not ours to stat */ }
      if (ageMs < CORRUPT_LOCK_SETTLE_MS) {
        throw new CliError(
          'LOCKED',
          `Lock file is corrupt but was written ${Math.round(ageMs / 1000)}s ago; another process may still be creating it.`,
          { hint: `Run "quilltap lock clean" again in a few seconds. Path: ${lockPath}` },
        );
      }
      // Still the same unreadable file, under the mutex: a server that has
      // since replaced it with a real lock keeps it.
      let judgedMtimeMs = null;
      try { judgedMtimeMs = fs.statSync(lockPath).mtimeMs; } catch { /* gone */ }
      removeLockExclusively(
        lockPath,
        null,
        () => {
          if (readLockRecord(lockPath).state !== 'corrupt') return false;
          try { return fs.statSync(lockPath).mtimeMs === judgedMtimeMs; } catch { return false; }
        },
        opts.lockStatus ? '  Removed corrupt lock file.' : `Removed corrupt lock file: ${lockPath}`,
      );
      return { lockPath, state: 'corrupt', removed: true };
    }
    if (!opts.lockStatus) {
      throw new CliError('ERROR', `Lock file exists but is corrupt or unreadable: ${lockPath}`, {
        hint: 'Remove it with `quilltap lock clean` once nothing is using the instance.',
      });
    }
    return { lockPath, state: 'corrupt', display: 'CORRUPT' };
  }
  const lock = read.state === 'ok' ? read.lock : null;

  // status: display current lock state
  if (opts.lockStatus) {
    const C = out().palette('stdout');
    if (!lock) {
      say('No instance lock found. Database is not currently claimed.');
      say(`  Lock path: ${lockPath}`);
      return { lockPath, state: 'absent', display: 'NONE' };
    }

    const { state, reason, sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh } =
      assessLock(lock, hostname);

    // Status line. `display` is its first word: the arms are more cautious
    // than the verdict in one case (a fresh heartbeat over a dead PID shows
    // ACTIVE though the verdict is stale), so both go in the JSON.
    let status;
    let display;
    if (alive && isNode) {
      display = 'ACTIVE';
      status = `${C.green}ACTIVE${C.reset} (process confirmed running)`;
    } else if (state === 'suspect') {
      display = 'SUSPECT';
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      status = `${C.yellow}SUSPECT${C.reset} (PID alive but does not look like Quilltap — possible PID reuse; heartbeat ${ageStr} ago)` +
        ` — will be auto-claimed once the heartbeat is ${describeFreshWindow()} stale`;
    } else if (heartbeatFresh) {
      display = 'ACTIVE';
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      status = `${C.green}ACTIVE${C.reset} (${lock.environment || 'unknown'}, heartbeat ${ageStr} ago)`;
    } else if (!sameHost) {
      display = 'STALE';
      status = `${C.yellow}STALE (${lock.environment || 'unknown'} on ${lock.hostname}, no recent heartbeat)${C.reset} — will be auto-claimed on next startup`;
    } else if (alive) {
      display = 'STALE';
      status = `${C.yellow}STALE (PID alive but does not look like Quilltap, and no recent heartbeat — PID reused)${C.reset} — will be auto-claimed on next startup`;
    } else {
      display = 'STALE';
      status = `${C.red}STALE (process dead)${C.reset} — will be auto-claimed on next startup`;
    }

    say(`Instance Lock Status: ${status}`);
    say('');
    say(`  PID:          ${lock.pid}`);
    say(`  Hostname:     ${lock.hostname}${sameHost ? ' (this host)' : ` (recorded name differs from ours: ${hostname})`}`);
    say(`  Environment:  ${lock.environment || 'unknown'}`);
    say(`  Process:      ${lock.processTitle || 'unknown'}`);
    say(`  Started:      ${lock.startedAt || 'unknown'}`);
    const host = lockHost(lock);
    if (host) {
      say(`  Address:      ${host}`);
    }
    if (Number.isInteger(lock.port)) {
      say(`  Port:         ${lock.port}`);
    }

    let possiblyHung = false;

    // Show heartbeat age if available
    if (lock.lastHeartbeat) {
      const heartbeatAge = Math.round((Date.now() - new Date(lock.lastHeartbeat).getTime()) / 1000);
      let heartbeatDisplay;
      if (heartbeatAge < 120) {
        heartbeatDisplay = `${heartbeatAge}s ago`;
      } else if (heartbeatAge < 7200) {
        heartbeatDisplay = `${Math.round(heartbeatAge / 60)}m ago`;
      } else {
        heartbeatDisplay = `${Math.round(heartbeatAge / 3600)}h ago`;
      }
      // Warn if a Quilltap-shaped holder's heartbeat is older than the
      // freshness window (process may be hung). A PID that is not Quilltap's
      // is a reused one, not a hung server.
      if (alive && isNode && heartbeatAge > Math.round(HEARTBEAT_FRESH_MS / 1000)) {
        possiblyHung = true;
        heartbeatDisplay = `${C.yellow}${heartbeatDisplay} (stale — process may be hung)${C.reset}`;
      }
      say(`  Heartbeat:    ${heartbeatDisplay}`);
    }

    say(`  Lock file:    ${lockPath}`);

    const history = Array.isArray(lock.history) ? lock.history : [];
    if (history.length > 0) {
      say('');
      say(`  Recent history (${history.length} entries):`);
      const recent = history.slice(-10);
      for (const entry of recent) {
        const ts = entry.timestamp ? entry.timestamp.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '?';
        const detail = entry.detail ? ` — ${entry.detail}` : '';
        say(`    [${ts}] ${entry.event} (PID ${entry.pid})${detail}`);
      }
      if (history.length > 10) {
        say(`    ... and ${history.length - 10} earlier entries`);
      }
    }
    return {
      lockPath,
      state,
      display,
      reason,
      ...lockFacts(lock),
      sameHost,
      alive,
      isNode,
      heartbeatAgeMs: Number.isFinite(heartbeatAgeMs) ? heartbeatAgeMs : null,
      heartbeatFresh,
      possiblyHung,
      history,
    };
  }

  // clean: remove stale locks only
  if (opts.lockClean) {
    if (!lock) {
      say('No lock file found. Nothing to clean.');
      return { lockPath, state: 'absent', removed: false };
    }

    const { state, reason, sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh } =
      assessLock(lock, hostname);

    if (alive && isNode) {
      throw new CliError('LOCKED', `Lock is held by a live Quilltap process (PID ${lock.pid}). Cannot clean.`, {
        hint: 'Stop the running instance first, or force it with `quilltap lock override --write`.',
      });
    } else if (heartbeatFresh) {
      // Reached only when `alive` is false — the arm above has already claimed
      // every confirmed-live case — so this must not assert that anything is
      // running. Freshness alone is the deliberate fallback (bug 126) for
      // environments where PID checks are unreliable; the refusal is right,
      // and what it says is simply what was tested.
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      throw new CliError('LOCKED', `Lock heartbeat is still fresh (${ageStr} ago). Cannot clean.`, {
        hint:
          `A lock counts as held until its heartbeat is ${describeFreshWindow()} stale, even if its process has gone. ` +
          'Wait it out, or force it with `quilltap lock override --write`.',
      });
    } else if (alive && !isNode) {
      say(`Lock references PID ${lock.pid} which is alive but does NOT look like a Quilltap process.`);
      say('This is likely a stale lock with a reused PID. Removing.');
    } else if (!sameHost) {
      say(`Lock was held by ${lock.environment || 'unknown'} on ${lock.hostname} with no recent heartbeat. Removing stale lock.`);
    } else {
      say(`Lock was held by PID ${lock.pid} which is no longer running. Removing stale lock.`);
    }

    // Write a final history entry before deleting
    const finalRecord = { ...lock, history: [...(lock.history || [])] };
    finalRecord.history.push({
      event: 'stale-claimed',
      pid: process.pid,
      hostname: hostname,
      timestamp: new Date().toISOString(),
      detail: `Cleaned via CLI (quilltap lock clean)`,
    });

    // Write final state then remove, under the claim mutex, and only if the
    // lock is still the stale one judged above (same holder, run and last
    // heartbeat, and still not live or fresh). The record is replaced whole,
    // never rewritten in place: a lock file caught half-written reads as a
    // crash leftover to a server starting at that moment.
    removeLockExclusively(
      lockPath,
      finalRecord,
      () => {
        const now = readLockRecord(lockPath);
        if (now.state !== 'ok' || !sameLockRecord(now.lock, lock, { heartbeat: true })) return false;
        const again = assessLock(now.lock, hostname);
        return !(again.alive && again.isNode) && !again.heartbeatFresh;
      },
      'Lock file removed.',
    );
    return { lockPath, state, reason, removed: true, ...lockFacts(lock) };
  }

  // override: remove the lock whatever its verdict
  if (opts.lockOverride) {
    const guard = opts.guard;
    if (!lock) {
      say('No lock file found. Nothing to override.');
      guard.nothingToChange();
      return { lockPath, state: 'absent', removed: false };
    }

    // Override forces whatever the verdict. The verdict — the same one the
    // server and the writers act on — only chooses what it warns about.
    const { state, reason, alive, isNode, heartbeatAgeMs } = assessLock(lock, hostname);

    // The preview: what would go, and what that risks (§5.5). Without
    // --write, nothing below it runs; with it, the warnings below say it.
    const previewing = !guard.flags.write;
    const tell = (text) => { if (previewing) say(text); };
    if (state === 'active') {
      tell(alive && isNode
        ? `The lock is held by a live process (PID ${lock.pid}, ${lock.environment || 'unknown'}).`
        : `The lock is still held — ${reason}.`);
      tell('Overriding it may corrupt the database if that instance is still writing.');
    } else if (state === 'suspect') {
      tell(`The lock's PID ${lock.pid} is alive but does not look like a Quilltap process; its heartbeat is ${Math.round(heartbeatAgeMs / 1000)}s old.`);
      tell('The PID has probably been reused, but if a Quilltap instance is still writing, overriding may corrupt the database.');
    } else {
      tell(`The lock is stale (${reason}).`);
    }
    tell(`Would remove: ${lockPath}`);
    const preview = { lockPath, state, reason, removed: false, ...lockFacts(lock) };
    if (!(await guard.confirmWrite(preview))) return guard.dryRun(preview);

    // Overriding a held lock is a warning: on stderr in text mode, in the
    // envelope's warnings under --json.
    if (state === 'active') {
      const first = alive && isNode
        ? `Overriding lock held by live process (PID ${lock.pid}, ${lock.environment || 'unknown'}).`
        : `Overriding a lock that is still held — ${reason}.`;
      const second = 'The other instance may corrupt the database if it is still writing.';
      out().warn('LOCK_OVERRIDDEN_HELD', `${first} ${second}`, { text: `WARNING: ${first}\n${second}`, always: true });
    } else if (state === 'suspect') {
      const first =
        `Overriding a lock whose PID ${lock.pid} is alive but does not look like a Quilltap process, ` +
        `with a heartbeat only ${Math.round(heartbeatAgeMs / 1000)}s old.`;
      const second = 'The PID has probably been reused, but if a Quilltap instance is still writing, it may corrupt the database.';
      out().warn('LOCK_OVERRIDDEN_SUSPECT', `${first} ${second}`, { text: `WARNING: ${first}\n${second}`, always: true });
    } else {
      say(`Overriding stale lock (${reason}).`);
    }

    // Record override in history
    const finalRecord = { ...lock, history: [...(lock.history || [])] };
    finalRecord.history.push({
      event: 'override',
      pid: process.pid,
      hostname: hostname,
      timestamp: new Date().toISOString(),
      detail: `Manual override via CLI (quilltap lock override) — ` +
              (state === 'stale' ? `stale: ${reason}` : `overriding a held lock (${state}): ${reason}`),
    });

    // Write final state then remove so next startup gets a clean acquire —
    // under the claim mutex, and only if the lock is still the one warned
    // about (same holder and run; a live holder's heartbeat may have moved).
    removeLockExclusively(
      lockPath,
      finalRecord,
      () => {
        const now = readLockRecord(lockPath);
        return now.state === 'ok' && sameLockRecord(now.lock, lock, { heartbeat: false });
      },
      'Lock file removed. Next Quilltap startup will acquire a fresh lock.',
    );
    return { lockPath, state, reason, removed: true, ...lockFacts(lock) };
  }
  return null;
}

/** The instance's data directory, through the dispatcher's one resolver. */
function dataDirOf(ctx) {
  const resolved = ctx.instance();
  require('./db-helpers').printDefaultInstanceHint(resolved);
  return resolved.dataDir;
}

const handlers = {
  status: (input, ctx) => handleLockCommand(dataDirOf(ctx), { lockStatus: true }),
  clean: (input, ctx) => handleLockCommand(dataDirOf(ctx), { lockClean: true }),
  override: (input, ctx) => handleLockCommand(dataDirOf(ctx), { lockOverride: true, guard: ctx }),
};

module.exports = { handlers, handleLockCommand };
