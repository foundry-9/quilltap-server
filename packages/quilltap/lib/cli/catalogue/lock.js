'use strict';

/** `quilltap lock`: the instance lock (was `db --lock-status|--lock-clean|--lock-override`). */

module.exports = [
  {
    name: 'lock',
    group: 'maintenance',
    summary: "Show or clear an instance's lock",
    details:
      'A running Quilltap server holds its instance\'s lock (quilltap.lock in the data directory) and refreshes ' +
      'its heartbeat; the CLI\'s writers hold it while they run. A lock left by a server that stopped without ' +
      'cleaning up is stale, and the next start claims it by itself.',
    examples: ['quilltap lock status --instance Sandbox'],
  },
  {
    name: 'lock status',
    summary: 'Who holds the lock, and whether it is live',
    details:
      'ACTIVE: a live Quilltap process holds it, or its heartbeat is fresh. SUSPECT: its process is alive but does ' +
      'not look like Quilltap (a reused PID) and its heartbeat is recent. STALE: nothing holds it; the next start ' +
      'claims it. With --json, data is the assessment: state, display, the recorded facts and the recent history.',
    effect: 'read',
    needsServer: 'never',
    nativeDriver: false,
    output: 'LockStatus',
    examples: ['quilltap lock status --instance Sandbox', 'quilltap lock status --json --instance Sandbox'],
    handler: ['lock-commands', 'status'],
  },
  {
    name: 'lock clean',
    summary: 'Remove a stale or damaged lock (never a held one)',
    details:
      'Refuses (exit 5, LOCKED) while the lock is held: by a live Quilltap process, or with a heartbeat still ' +
      'fresh. A corrupt lock file is removed once it is a few seconds old.',
    effect: 'write',
    needsServer: 'never',
    nativeDriver: false,
    output: 'LockRemoval',
    examples: ['quilltap lock clean --instance Sandbox'],
    handler: ['lock-commands', 'clean'],
  },
  {
    name: 'lock override',
    summary: 'Remove the lock even if it is held',
    grammar: '[--write | --dry-run]',
    details:
      'Destructive: a server still writing beside another may corrupt the database. Without --write the command ' +
      'shows the lock and what it would remove, changes nothing, and asks on a terminal; elsewhere it exits 2 ' +
      '(WRITE_REQUIRED), or 0 with --dry-run. Overriding a live or suspect lock always prints a warning on stderr.',
    effect: 'destructive',
    needsServer: 'never',
    nativeDriver: false,
    output: 'LockRemoval',
    examples: ['quilltap lock override --dry-run --instance Sandbox', 'quilltap lock override --write --instance Sandbox'],
    handler: ['lock-commands', 'override'],
  },
];
