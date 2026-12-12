'use strict';

/**
 * The single-purpose commands: logs, migrations, maintenance, file-verify,
 * completion, and the three developer diagnostics under `dev`.
 */

module.exports = [
  {
    name: 'logs',
    group: 'everyday',
    summary: "Print or follow an instance's log files",
    grammar: '[--stream <names>] [--level <level>] [--since <time>] [--until <time>] [--tail N] [--grep <pattern>] [-f]',
    details:
      'Streams: combined (default), error, stdout, stderr, startup, or several separated by commas. --grep keeps the ' +
      'lines that match a JavaScript regular expression, searching the whole file; --tail then keeps the last N of them (default 100, ' +
      '0 for all). --level keeps the entries of that level and more severe (error, warn, info, debug, trace); ' +
      '--since and --until keep the entries whose timestamp falls in that window. With any of those three, the ' +
      'rolled files of combined and error (combined.0.log … combined.9.log) are read too, and a line that is not a ' +
      'log entry is left out. With --json, data is the lines, each the parsed log object (or { raw } for a line that is not ' +
      'JSON, and a stream field when several streams are read); with -f and --json, one such object per line as ' +
      'NDJSON, without the envelope.',
    flags: [
      { name: 'stream', type: 'string', value: 'names', complete: { values: ['combined', 'error', 'stdout', 'stderr', 'startup'], comma: true }, summary: 'Which log files, comma-separated (default combined)' },
      { name: 'level', type: 'enum', values: ['error', 'warn', 'info', 'debug', 'trace'], value: 'level', summary: 'Only entries of this level or more severe' },
      { name: 'since', type: 'time', value: 'time', summary: 'Only entries at or after this time' },
      { name: 'until', type: 'time', value: 'time', summary: 'Only entries at or before this time' },
      { name: 'tail', type: 'string', value: 'n', summary: 'How many lines (default 100; 0 for all)' },
      { name: 'grep', type: 'string', value: 'pattern', summary: 'Only lines matching this JavaScript regular expression (case-sensitive)' },
      { name: 'follow', short: 'f', type: 'boolean', summary: 'Keep printing new lines until Ctrl+C' },
    ],
    effect: 'read',
    needsServer: 'never',
    stream: true,
    output: 'LogLines',
    examples: [
      'quilltap logs --instance Sandbox',
      'quilltap logs --stream error --tail 50 --instance Sandbox',
      'quilltap logs --level error --since today --json --instance Sandbox',
      'quilltap logs --grep "memory" --instance Sandbox',
      'quilltap logs -f --instance Sandbox',
    ],
    handler: ['logs-commands', 'logs'],
  },
  {
    name: 'migrations',
    group: 'maintenance',
    summary: 'Which migrations have run and which are pending',
    examples: ['quilltap migrations status --instance Sandbox'],
  },
  {
    name: 'migrations status',
    summary: 'Applied and pending migrations',
    effect: 'read',
    needsServer: 'never',
    output: 'MigrationsStatus',
    examples: ['quilltap migrations status --instance Sandbox'],
    handler: ['migrations-commands', 'status'],
  },
  {
    name: 'migrations pending',
    summary: 'Migrations not recorded as applied',
    details:
      'Lists the migrations this CLI knows that the instance has not recorded as applied. The server records a ' +
      'migration only when it runs it, so some on this list may have been checked at a start and had nothing to ' +
      'do; they stay listed. Any with work to do runs at the next start.',
    effect: 'read',
    needsServer: 'never',
    output: 'MigrationsPending',
    examples: ['quilltap migrations pending --instance Sandbox'],
    handler: ['migrations-commands', 'pending'],
  },
  {
    // Gone: the CLI never runs migrations. "migrations run --dry-run" is the
    // old spelling of "migrations pending" (lib/cli/aliases.js); without
    // --dry-run the command refuses and points there.
    name: 'migrations run',
    hidden: true,
    summary: 'Old spelling of "migrations pending" (with --dry-run); the CLI never runs migrations',
    grammar: '--dry-run',
    flags: [{ name: 'dry-run', type: 'boolean', summary: 'Show what would run' }],
    effect: 'read',
    needsServer: 'never',
    output: 'MigrationsPending',
    examples: ['quilltap migrations run --instance Sandbox'],
    handler: ['migrations-commands', 'run'],
  },
  {
    name: 'maintenance',
    group: 'maintenance',
    summary: 'Retention and cleanup sweeps',
    details: 'The stale-chat asset collapse (superseded story backgrounds and avatars) runs only on the server\'s daily tick, not from the CLI.',
    examples: ['quilltap maintenance status --instance Sandbox'],
  },
  {
    name: 'maintenance status',
    summary: 'The last sweep time and a dry-run count of what would be removed',
    effect: 'read',
    needsServer: 'never',
    output: 'MaintenanceStatus',
    examples: ['quilltap maintenance status --instance Sandbox --json'],
    handler: ['maintenance-commands', 'status'],
  },
  {
    name: 'maintenance run',
    summary: 'Run the cleanup sweeps once',
    details:
      'Removes finished background jobs, closed terminal sessions and their transcripts, and orphaned mount-index ' +
      'files: destructive, so it needs --write. Without it the command prints what "maintenance status" prints, ' +
      'changes nothing, and asks on a terminal; elsewhere it exits 2 (WRITE_REQUIRED), or 0 with --dry-run. With ' +
      '--write it takes the instance lock and refuses while the server holds it (exit 5).',
    effect: 'destructive',
    needsServer: 'never',
    output: 'MaintenanceRun',
    examples: ['quilltap maintenance run --dry-run --instance Sandbox', 'quilltap maintenance run --write --instance Sandbox'],
    handler: ['maintenance-commands', 'run'],
  },
  {
    name: 'maintenance relink-from-backup',
    summary: 'Point pictures and attachments that lost their file record back at the stored copy, using an older backup',
    grammar: '<backup> [--list] [--write | --dry-run]',
    details:
      'Some references (a chat\'s story background, an avatar, an attachment) can name a file record that was deleted ' +
      'while the picture itself still sits in a document store. An older main-database backup (a file in the ' +
      'instance\'s data/backups folder, quilltap-YYYY-MM-DDTHHmmss.db) still has the record and its content hash; ' +
      'the running server finds a stored copy with that hash and points the references at it. Without --write the ' +
      'server rehearses the repair and changes nothing; on a terminal the command then asks whether to apply it, ' +
      'elsewhere it exits 2 (WRITE_REQUIRED), or 0 with --dry-run. A record whose content no store holds is ' +
      'reported and left alone. Safe to run again: a repaired reference is not matched twice. Run it with each ' +
      'older backup in turn to reach records deleted at different times.',
    args: [{ name: 'backup', required: true, summary: 'A backup file name in data/backups (quilltap-YYYY-MM-DDTHHmmss.db)' }],
    flags: [{ name: 'list', type: 'boolean', summary: 'List each match and each unmatched id' }],
    effect: 'write',
    writeGuard: true,
    needsServer: 'always',
    output: 'RelinkFromBackup',
    // A one-off repair for a person to run, not an agent's tool.
    mcp: false,
    examples: [
      'quilltap maintenance relink-from-backup quilltap-2026-04-01T120000.db --dry-run --instance Sandbox',
      'quilltap maintenance relink-from-backup quilltap-2026-04-01T120000.db --write --instance Sandbox',
    ],
    handler: ['relink-from-backup-command', 'relinkFromBackup'],
  },
  {
    name: 'file-verify',
    group: 'maintenance',
    summary: "Download an instance's cloud-evicted data files",
    grammar: '[--all] [--stall-ms <ms>]',
    details:
      'Reads each evicted (dataless) top-level file of the data directory, which makes the cloud provider (iCloud ' +
      'Drive and the like) download it, so the databases are local before anything opens them. Safe to repeat; ' +
      'does nothing when nothing is evicted. The backups/ folder is left alone. Detection works on macOS only. ' +
      'Exit 0 when every file was read (or none needed it), 1 when a file did not finish downloading.',
    flags: [
      { name: 'all', type: 'boolean', summary: 'Read every top-level file, not only evicted ones' },
      // Not an input of `quilltap mcp`.
      { name: 'stall-ms', type: 'string', value: 'ms', mcp: false, summary: 'Call a download stalled after this long with no bytes (default 30000)' },
    ],
    effect: 'read',
    needsServer: 'never',
    nativeDriver: false,
    output: 'FileVerify',
    examples: ['quilltap file-verify --instance Sandbox', 'quilltap file-verify --instance Sandbox --json', 'quilltap file-verify -d ~/iCloud/Quilltap/Sandbox'],
    handler: ['file-verify-commands', 'fileVerify'],
  },
  {
    name: 'completion',
    group: 'developer',
    summary: 'Print a shell completion script',
    grammar: '<bash|zsh|fish>',
    details:
      'Bash: quilltap completion bash >> ~/.bashrc. Zsh: quilltap completion zsh > ~/.zsh/completions/_quilltap, ' +
      'with fpath=(~/.zsh/completions $fpath) in ~/.zshrc. Fish: quilltap completion fish > ' +
      '~/.config/fish/completions/quilltap.fish.',
    args: [{ name: 'shell', required: true, complete: ['bash', 'zsh', 'fish'], summary: 'bash, zsh or fish' }],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    output: 'CompletionScript',
    examples: ['quilltap completion zsh', 'quilltap completion bash >> ~/.bashrc'],
    handler: ['completion-commands', 'completion'],
  },
  {
    name: 'dev',
    group: 'developer',
    summary: 'Developer diagnostics for memory extraction and recall',
    details: 'Each asks the running server; none saves anything on it. memory-diff writes two JSON files on disk.',
    examples: ['quilltap dev recall-replay <chatId> --turn 42 --instance Sandbox'],
  },
  {
    name: 'dev memory-diff',
    summary: "Dump a chat's memories and dry-run their re-extraction",
    grammar: '<chatId> [--out <dir>] [--concurrency N]',
    details:
      'Reads the chat\'s memories from the database and runs a dry-run re-extraction on the running server. Writes ' +
      '<out>/<chatId>-existing.json and <out>/<chatId>-extracted.json. Nothing is saved on the server. ' +
      '--concurrency: cloud cheap-LLMs can handle 8–16; keep it low for a local Ollama to avoid saturating the model.',
    args: [{ name: 'chatId', required: true, summary: 'The chat id' }],
    flags: [
      { name: 'out', type: 'string', value: 'dir', complete: 'dir', summary: 'Output directory (default: the current one)' },
      { name: 'concurrency', type: 'integer', min: 1, max: 32, value: 'n', summary: 'Turns processed at once (default 4)' },
    ],
    effect: 'write',
    needsServer: 'always',
    output: 'MemoryDiff',
    aliases: [{ spelling: 'memory-diff' }],
    examples: ['quilltap dev memory-diff <chatId> --instance Sandbox', 'quilltap dev memory-diff <chatId> --out /tmp/extract-diff --concurrency 8 --instance Sandbox'],
    handler: ['memory-diff-command', 'memoryDiff'],
  },
  {
    name: 'dev recall-replay',
    summary: "Replay a turn's memory recall, old ranking against episodic",
    grammar: '<chatId> [--turn N] [--char <characterId>] [--limit N] [--memory-budget N] [--tuning <json> | --tuning-file <path>] [--signals-from <path>] [--as-of]',
    details:
      'Asks the running server to replay the recall for one turn and prints the candidate table for the old ranking ' +
      'and the episodic one, the text fallback, and the stage trace. Nothing is saved. --limit defaults to the larger ' +
      'of 25 and the new path\'s head size + 10. With --memory-budget the new path\'s selected rows follow the ' +
      'budget-sized dynamic head; the old path keeps the fixed 5-entry head. --tuning takes retuning constants for the ' +
      'new path only, as JSON, for example \'{"boostGateAbs":0.45,"boostGateMargin":0.15,"boostGateRamp":0.1,"boostCap":1.6}\'. ' +
      'Keys: boostGateAbs, boostGateMargin, boostGateRamp, boostCap, freshBypassesGate, windowBypassesGate, multipliers ' +
      '({RECALL_MULTIPLIERS key: value}), specificAnchors, anchorMinHits, anchorOrder, backgroundReserve, ' +
      'innerCircleShare, innerCircleAllowance ([3,2,1] = digests per member by tier). Unknown keys are rejected. ' +
      'With --json the replay is the envelope\'s data; --signals-from takes that output (or an older bare replay).',
    args: [{ name: 'chatId', required: true, summary: 'The chat id' }],
    flags: [
      { name: 'turn', type: 'integer', min: 1, value: 'n', summary: '1-based interchange to replay (default the last)' },
      { name: 'char', type: 'string', value: 'characterId', summary: 'Whose memories (default the first LLM-controlled participant)' },
      { name: 'limit', type: 'integer', min: 1, max: 100, value: 'n', summary: 'Candidate rows per path' },
      { name: 'memory-budget', type: 'integer', min: 1, value: 'tokens', summary: 'Memory token budget' },
      { name: 'tuning', type: 'string', value: 'json', summary: 'Retuning constants for the new path only' },
      { name: 'tuning-file', type: 'string', value: 'path', complete: 'file', summary: 'Read --tuning from a file' },
      { name: 'signals-from', type: 'string', value: 'path', complete: 'file', summary: 'Reuse the signals of an earlier --json replay' },
      { name: 'as-of', type: 'boolean', summary: "Search only memories made before the turn's opening message" },
    ],
    effect: 'read',
    needsServer: 'always',
    output: 'RecallReplay',
    aliases: [{ spelling: 'recall-replay' }],
    examples: ['quilltap dev recall-replay <chatId> --turn 42 --instance Sandbox', 'quilltap dev recall-replay <chatId> --turn 42 --json --instance Sandbox'],
    handler: ['recall-replay-command', 'recallReplay'],
  },
  {
    name: 'dev anchor-probe',
    summary: 'Probe whether episodic anchor lines stop reinforcement at admission',
    grammar: '<characterId> [--limit N]',
    args: [{ name: 'characterId', required: true, summary: 'The character id' }],
    flags: [
      { name: 'limit', type: 'integer', min: 1, max: 200, value: 'n', summary: 'Recent memories to sample (default 50). Costs embedding calls, up to about 7 per row' },
    ],
    effect: 'read',
    needsServer: 'always',
    output: 'AnchorProbe',
    aliases: [{ spelling: 'anchor-probe' }],
    examples: ['quilltap dev anchor-probe <characterId> --instance Sandbox', 'quilltap dev anchor-probe <characterId> --limit 20 --instance Sandbox'],
    handler: ['anchor-probe-command', 'anchorProbe'],
  },
];
