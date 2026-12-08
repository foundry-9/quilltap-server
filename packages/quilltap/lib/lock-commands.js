'use strict';

/**
 * The instance lock commands: `db --lock-status`, `db --lock-clean` and
 * `db --lock-override` (lib/db-raw.js calls handleLockCommand).
 */

const fs = require('fs');
const path = require('path');
const { palette } = require('./cli/colour');

// The lock is read and judged in ../lib/lock-helpers.js. `assessLock` there is
// the one predicate for "is this lock held", shared with the commands that
// write (`db --write`, `db optimize`, `instances restore-key`, `maintenance
// run`, each of which holds the lock while it runs); nothing in this file probes a PID or measures a heartbeat itself.
//
// The arms below word their output from the verdict it returns (`state`,
// `reason`) and the facts behind it (`alive`, `isNode`, `heartbeatFresh`,
// ...). In one case they are more cautious than its verdict: a fresh heartbeat
// over a dead PID recorded under our own hostname. The verdict there is stale
// — the server and the writers claim such a lock at once — but `--lock-status`
// shows it as ACTIVE by heartbeat and `--lock-clean` refuses to remove it
// until the heartbeat has aged out (lock-clean-refusal.test.ts pins that
// wording). `--lock-override` forces whatever the verdict, and words its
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
 * `stillRemovable` re-reads and re-judges the lock inside the mutex. Exits 1
 * when the lock changed, another process is mid-claim, or the unlink fails.
 */
function removeLockExclusively(lockPath, finalRecord, stillRemovable, removedMessage) {
  let outcome;
  try {
    outcome = removeLockUnderClaimMutex(lockPath, finalRecord, stillRemovable);
  } catch (err) {
    console.error(`Failed to remove lock file: ${err.message}`);
    process.exit(1);
  }
  if (outcome === 'removed') {
    console.log(removedMessage);
    return;
  }
  if (outcome === 'busy') {
    console.error('Another process is claiming the lock right now, so it was left alone. Check `quilltap db --lock-status` and try again.');
  } else {
    console.error('The lock changed while it was being removed (another process took or refreshed it), so it was left alone.');
    console.error('Check `quilltap db --lock-status` and try again.');
  }
  process.exit(1);
}

/**
 * The freshness window in words, derived from the constant the check actually
 * uses — so the sentence `--lock-clean` prints cannot drift away from the
 * behaviour it describes.
 */
function describeFreshWindow() {
  const seconds = Math.round(HEARTBEAT_FRESH_MS / 1000);
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  const minutes = seconds / 60;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/**
 * Handle --lock-status, --lock-clean, --lock-override commands.
 */
function handleLockCommand(dataDir, opts) {
  const lockPath = path.join(dataDir, 'quilltap.lock');
  const hostname = require('os').hostname();

  // Read lock file
  const read = readLockRecord(lockPath);
  if (read.state === 'corrupt') {
    if (opts.lockStatus) {
      console.log('Lock file exists but is corrupt or unreadable.');
      console.log(`  Path: ${lockPath}`);
    }
    // `--lock-clean` works on its own here too: it is what `db --write` tells
    // the operator to run when it meets a corrupt lock, and it used to do
    // nothing unless `--lock-status` came with it.
    if (opts.lockClean) {
      // A file that could not be read at all (permissions, an I/O error) may be
      // a live holder's lock, so it is not ours to remove. Only a file that
      // was read and is not a lock record is a crash's leftover.
      if (read.error && read.error.code) {
        console.error(`Lock file could not be read (${read.error.code}), so it will not be removed: ${lockPath}`);
        console.error('Fix what is stopping the read, or delete the file yourself once nothing is using the instance.');
        process.exit(1);
      }
      // A file written moments ago may be a lock some process is still filling
      // in (the same grace the server gives before it claims one).
      let ageMs = Infinity;
      try { ageMs = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { /* gone, or not ours to stat */ }
      if (ageMs < CORRUPT_LOCK_SETTLE_MS) {
        console.error(
          `Lock file is corrupt but was written ${Math.round(ageMs / 1000)}s ago; another process may still be creating it.`
        );
        console.error(`Run --lock-clean again in a few seconds. Path: ${lockPath}`);
        process.exit(1);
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
    } else if (!opts.lockStatus) {
      console.error(`Lock file exists but is corrupt or unreadable: ${lockPath}`);
      console.error('Remove it with `quilltap db --lock-clean` once nothing is using the instance.');
      process.exit(1);
    }
    return;
  }
  const lock = read.state === 'ok' ? read.lock : null;

  // --lock-status: display current lock state
  if (opts.lockStatus) {
    const C = palette(process.stdout);
    if (!lock) {
      console.log('No instance lock found. Database is not currently claimed.');
      console.log(`  Lock path: ${lockPath}`);
      return;
    }

    const { state, sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh } =
      assessLock(lock, hostname);

    // Status line
    let status;
    if (alive && isNode) {
      status = `${C.green}ACTIVE${C.reset} (process confirmed running)`;
    } else if (state === 'suspect') {
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      status = `${C.yellow}SUSPECT${C.reset} (PID alive but does not look like Quilltap — possible PID reuse; heartbeat ${ageStr} ago)` +
        ` — will be auto-claimed once the heartbeat is ${describeFreshWindow()} stale`;
    } else if (heartbeatFresh) {
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      status = `${C.green}ACTIVE${C.reset} (${lock.environment || 'unknown'}, heartbeat ${ageStr} ago)`;
    } else if (!sameHost) {
      status = `${C.yellow}STALE (${lock.environment || 'unknown'} on ${lock.hostname}, no recent heartbeat)${C.reset} — will be auto-claimed on next startup`;
    } else if (alive) {
      status = `${C.yellow}STALE (PID alive but does not look like Quilltap, and no recent heartbeat — PID reused)${C.reset} — will be auto-claimed on next startup`;
    } else {
      status = `${C.red}STALE (process dead)${C.reset} — will be auto-claimed on next startup`;
    }

    console.log(`Instance Lock Status: ${status}`);
    console.log();
    console.log(`  PID:          ${lock.pid}`);
    console.log(`  Hostname:     ${lock.hostname}${sameHost ? ' (this host)' : ` (recorded name differs from ours: ${hostname})`}`);
    console.log(`  Environment:  ${lock.environment || 'unknown'}`);
    console.log(`  Process:      ${lock.processTitle || 'unknown'}`);
    console.log(`  Started:      ${lock.startedAt || 'unknown'}`);
    if (Number.isInteger(lock.port)) {
      console.log(`  Port:         ${lock.port}`);
    }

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
        heartbeatDisplay = `${C.yellow}${heartbeatDisplay} (stale — process may be hung)${C.reset}`;
      }
      console.log(`  Heartbeat:    ${heartbeatDisplay}`);
    }

    console.log(`  Lock file:    ${lockPath}`);

    if (lock.history && lock.history.length > 0) {
      console.log();
      console.log(`  Recent history (${lock.history.length} entries):`);
      const recent = lock.history.slice(-10);
      for (const entry of recent) {
        const ts = entry.timestamp ? entry.timestamp.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '?';
        const detail = entry.detail ? ` — ${entry.detail}` : '';
        console.log(`    [${ts}] ${entry.event} (PID ${entry.pid})${detail}`);
      }
      if (lock.history.length > 10) {
        console.log(`    ... and ${lock.history.length - 10} earlier entries`);
      }
    }
    return;
  }

  // --lock-clean: remove stale locks only
  if (opts.lockClean) {
    if (!lock) {
      console.log('No lock file found. Nothing to clean.');
      return;
    }

    const { sameHost, alive, isNode, heartbeatAgeMs, heartbeatFresh } =
      assessLock(lock, hostname);

    if (alive && isNode) {
      console.log(`Lock is held by a live Quilltap process (PID ${lock.pid}). Cannot clean.`);
      console.log('Stop the running instance first, or use --lock-override to force.');
      process.exit(1);
    } else if (heartbeatFresh) {
      // Reached only when `alive` is false — the arm above has already claimed
      // every confirmed-live case — so this must not assert that anything is
      // running. Freshness alone is the deliberate fallback (bug 126) for
      // environments where PID checks are unreliable; the refusal is right,
      // and what it says is simply what was tested.
      const ageStr = Math.round(heartbeatAgeMs / 1000) + 's';
      console.log(`Lock heartbeat is still fresh (${ageStr} ago). Cannot clean.`);
      console.log(
        `A lock counts as held until its heartbeat is ${describeFreshWindow()} stale, even if its process has gone. ` +
          'Wait it out, or use --lock-override to force.'
      );
      process.exit(1);
    } else if (alive && !isNode) {
      console.log(`Lock references PID ${lock.pid} which is alive but does NOT look like a Quilltap process.`);
      console.log('This is likely a stale lock with a reused PID. Removing.');
    } else if (!sameHost) {
      console.log(`Lock was held by ${lock.environment || 'unknown'} on ${lock.hostname} with no recent heartbeat. Removing stale lock.`);
    } else {
      console.log(`Lock was held by PID ${lock.pid} which is no longer running. Removing stale lock.`);
    }

    // Write a final history entry before deleting
    const finalRecord = { ...lock, history: [...(lock.history || [])] };
    finalRecord.history.push({
      event: 'stale-claimed',
      pid: process.pid,
      hostname: hostname,
      timestamp: new Date().toISOString(),
      detail: `Cleaned via CLI (quilltap db --lock-clean)`,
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
    return;
  }

  // --lock-override: remove the lock whatever its verdict
  if (opts.lockOverride) {
    if (!lock) {
      console.log('No lock file found. Nothing to override.');
      return;
    }

    // Override forces whatever the verdict. The verdict — the same one the
    // server and the writers act on — only chooses what it warns about.
    const { state, reason, alive, isNode, heartbeatAgeMs } = assessLock(lock, hostname);

    if (state === 'active') {
      if (alive && isNode) {
        console.log(`WARNING: Overriding lock held by live process (PID ${lock.pid}, ${lock.environment || 'unknown'}).`);
      } else {
        console.log(`WARNING: Overriding a lock that is still held — ${reason}.`);
      }
      console.log('The other instance may corrupt the database if it is still writing.');
    } else if (state === 'suspect') {
      console.log(
        `WARNING: Overriding a lock whose PID ${lock.pid} is alive but does not look like a Quilltap process, ` +
          `with a heartbeat only ${Math.round(heartbeatAgeMs / 1000)}s old.`
      );
      console.log('The PID has probably been reused, but if a Quilltap instance is still writing, it may corrupt the database.');
    } else {
      console.log(`Overriding stale lock (${reason}).`);
    }

    // Record override in history
    const finalRecord = { ...lock, history: [...(lock.history || [])] };
    finalRecord.history.push({
      event: 'override',
      pid: process.pid,
      hostname: hostname,
      timestamp: new Date().toISOString(),
      detail: `Manual override via CLI (quilltap db --lock-override) — ` +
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
    return;
  }
}

module.exports = { handleLockCommand };
