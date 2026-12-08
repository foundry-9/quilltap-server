'use strict';

/**
 * The single-purpose commands: logs, sync, migrations, maintenance,
 * file-verify, completion, and the three developer diagnostics.
 */

const json = { name: 'json', type: 'boolean', summary: 'Print JSON' };

module.exports = [
  {
    name: 'logs',
    group: 'everyday',
    summary: "Print or follow an instance's log files",
    grammar: '[--stream <names>] [--tail N] [--grep <pattern>] [-f]',
    details:
      'Streams: combined (default), error, stdout, stderr, startup, or several separated by commas. --grep keeps the ' +
      'lines that match a JavaScript regular expression, searching the whole file; --tail then keeps the last N of them (default 100, ' +
      '0 for all).',
    flags: [
      { name: 'stream', type: 'string', value: 'names', summary: 'Which log files, comma-separated (default combined)' },
      { name: 'tail', type: 'string', value: 'n', summary: 'How many lines (default 100; 0 for all)' },
      { name: 'grep', type: 'string', value: 'pattern', summary: 'Only lines matching this JavaScript regular expression (case-sensitive)' },
      { name: 'follow', short: 'f', type: 'boolean', summary: 'Keep printing new lines until Ctrl+C' },
    ],
    effect: 'read',
    needsServer: 'never',
    stream: true,
    examples: [
      'quilltap logs --instance Sandbox',
      'quilltap logs --stream error --tail 50 --instance Sandbox',
      'quilltap logs --grep "memory" --instance Sandbox',
      'quilltap logs -f --instance Sandbox',
    ],
    handler: ['logs-commands', 'logs'],
  },
  {
    name: 'sync',
    group: 'data',
    summary: 'Mirror a database-backed document store and a directory, both ways',
    grammar: '<store|qtap://store/> <path> [--dry-run] [--direction both|to-disk|to-store] [--prefer newer|store|disk] [--no-delete] [--no-manifest] [--json]',
    details:
      'The two sides are compared by SHA-256 first and by modification time second. Whichever side changed is ' +
      'copied to the other; when both changed since the last run it is a conflict and is left alone. The directory ' +
      'is created if it is missing; a store is never created. Names beginning with a dot are skipped on both sides, ' +
      'except .quilltap-sync.json, the record of the last run. A binary file\'s description travels beside it as ' +
      '<file>.description.md. The server must be running; <path> is resolved on the server (under Docker it must ' +
      'sit inside a bind mount). Exit status: 0 clean, 1 an error or a failed action, 2 an unresolved conflict; ' +
      '--dry-run uses the same codes.',
    args: [
      { name: 'store', required: true, summary: 'A store name or id, or a qtap://store/ URI' },
      { name: 'path', required: true, summary: 'A directory' },
    ],
    flags: [
      { name: 'dry-run', type: 'boolean', summary: 'Plan and print; change nothing on either side' },
      { name: 'direction', type: 'string', value: 'which', summary: 'both (default), to-disk or to-store' },
      { name: 'prefer', type: 'string', value: 'which', summary: 'Resolve conflicts: newer (default), store or disk' },
      { name: 'no-delete', type: 'boolean', summary: 'Never carry a deletion to the other side' },
      { name: 'no-manifest', type: 'boolean', summary: 'Ignore .quilltap-sync.json (first-run rules every time)' },
      { name: 'json', type: 'boolean', summary: 'Machine-readable plan and results' },
    ],
    effect: 'write',
    needsServer: 'always',
    examples: [
      'quilltap sync Lore ~/Documents/lore --dry-run --instance Sandbox',
      'quilltap sync Lore ~/Documents/lore --prefer disk --instance Sandbox',
      'quilltap sync qtap://Lore/ ~/Documents/lore --direction to-disk --instance Sandbox',
    ],
    handler: ['sync-command', 'sync'],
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
    grammar: '[--json]',
    flags: [json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap migrations status --instance Sandbox'],
    handler: ['migrations-commands', 'status'],
  },
  {
    name: 'migrations pending',
    summary: 'Pending migrations only',
    grammar: '[--json]',
    flags: [json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap migrations pending --instance Sandbox'],
    handler: ['migrations-commands', 'pending'],
  },
  {
    name: 'migrations run',
    summary: 'What would run at the next start (with --dry-run; the CLI never runs migrations)',
    grammar: '--dry-run [--json]',
    flags: [{ name: 'dry-run', type: 'boolean', summary: 'Show what would run' }, json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap migrations run --dry-run --json --instance Sandbox'],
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
    grammar: '[--json]',
    flags: [json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap maintenance status --instance Sandbox --json'],
    handler: ['maintenance-commands', 'status'],
  },
  {
    name: 'maintenance run',
    summary: 'Run the cleanup sweeps once',
    grammar: '[--json]',
    details:
      'Removes finished background jobs, closed terminal sessions and their transcripts, and orphaned mount-index ' +
      'files. Takes the instance lock; refuses while the server holds it.',
    flags: [json],
    effect: 'destructive',
    needsServer: 'never',
    examples: ['quilltap maintenance run --instance Sandbox'],
    handler: ['maintenance-commands', 'run'],
  },
  {
    name: 'file-verify',
    group: 'maintenance',
    summary: "Download an instance's cloud-evicted data files",
    grammar: '[--all] [--stall-ms <ms>] [--json]',
    details:
      'Reads each evicted (dataless) top-level file of the data directory, which makes the cloud provider (iCloud ' +
      'Drive and the like) download it, so the databases are local before anything opens them. Safe to repeat; ' +
      'does nothing when nothing is evicted. The backups/ folder is left alone. Detection works on macOS only.',
    flags: [
      { name: 'all', type: 'boolean', summary: 'Read every top-level file, not only evicted ones' },
      { name: 'stall-ms', type: 'string', value: 'ms', summary: 'Call a download stalled after this long with no bytes (default 30000)' },
      json,
    ],
    effect: 'read',
    needsServer: 'never',
    nativeDriver: false,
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
    args: [{ name: 'shell', required: true, summary: 'bash, zsh or fish' }],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap completion zsh', 'quilltap completion bash >> ~/.bashrc'],
    handler: ['completion-commands', 'completion'],
  },
  {
    name: 'memory-diff',
    group: 'developer',
    summary: "Dump a chat's memories and dry-run their re-extraction",
    grammar: '<chatId> [--out <dir>] [--concurrency N]',
    details:
      'Reads the chat\'s memories from the database and runs a dry-run re-extraction on the running server. Writes ' +
      '<out>/<chatId>-existing.json and <out>/<chatId>-extracted.json. Nothing is saved on the server. ' +
      '--concurrency: cloud cheap-LLMs can handle 8–16; keep it low for a local Ollama to avoid saturating the model.',
    args: [{ name: 'chatId', required: true, summary: 'The chat id' }],
    flags: [
      { name: 'out', type: 'string', value: 'dir', summary: 'Output directory (default: the current one)' },
      { name: 'concurrency', type: 'integer', min: 1, max: 32, value: 'n', summary: 'Turns processed at once (default 4)' },
    ],
    effect: 'write',
    needsServer: 'always',
    examples: ['quilltap memory-diff <chatId> --instance Sandbox', 'quilltap memory-diff <chatId> --out /tmp/extract-diff --concurrency 8 --instance Sandbox'],
    handler: ['memory-diff-command', 'memoryDiff'],
  },
  {
    name: 'recall-replay',
    group: 'developer',
    summary: "Replay a turn's memory recall, old ranking against episodic",
    grammar: '<chatId> [--turn N] [--char <characterId>] [--limit N] [--memory-budget N] [--tuning <json> | --tuning-file <path>] [--signals-from <path>] [--as-of] [--json]',
    details:
      'Asks the running server to replay the recall for one turn and prints the candidate table for the old ranking ' +
      'and the episodic one, the text fallback, and the stage trace. Nothing is saved. --limit defaults to the larger ' +
      'of 25 and the new path\'s head size + 10. With --memory-budget the new path\'s selected rows follow the ' +
      'budget-sized dynamic head; the old path keeps the fixed 5-entry head. --tuning takes retuning constants for the ' +
      'new path only, as JSON, for example \'{"boostGateAbs":0.45,"boostGateMargin":0.15,"boostGateRamp":0.1,"boostCap":1.6}\'. ' +
      'Keys: boostGateAbs, boostGateMargin, boostGateRamp, boostCap, freshBypassesGate, windowBypassesGate, multipliers ' +
      '({RECALL_MULTIPLIERS key: value}), specificAnchors, anchorMinHits, anchorOrder, backgroundReserve, ' +
      'innerCircleShare, innerCircleAllowance ([3,2,1] = digests per member by tier). Unknown keys are rejected.',
    args: [{ name: 'chatId', required: true, summary: 'The chat id' }],
    flags: [
      { name: 'turn', type: 'integer', min: 1, value: 'n', summary: '1-based interchange to replay (default the last)' },
      { name: 'char', type: 'string', value: 'characterId', summary: 'Whose memories (default the first LLM-controlled participant)' },
      { name: 'limit', type: 'integer', min: 1, max: 100, value: 'n', summary: 'Candidate rows per path' },
      { name: 'memory-budget', type: 'integer', min: 1, value: 'tokens', summary: 'Memory token budget' },
      { name: 'tuning', type: 'string', value: 'json', summary: 'Retuning constants for the new path only' },
      { name: 'tuning-file', type: 'string', value: 'path', summary: 'Read --tuning from a file' },
      { name: 'signals-from', type: 'string', value: 'path', summary: 'Reuse the signals of an earlier --json replay' },
      { name: 'as-of', type: 'boolean', summary: "Search only memories made before the turn's opening message" },
      json,
    ],
    effect: 'read',
    needsServer: 'always',
    examples: ['quilltap recall-replay <chatId> --turn 42 --instance Sandbox', 'quilltap recall-replay <chatId> --turn 42 --json --instance Sandbox'],
    handler: ['recall-replay-command', 'recallReplay'],
  },
  {
    name: 'anchor-probe',
    group: 'developer',
    summary: 'Probe whether episodic anchor lines stop reinforcement at admission',
    grammar: '<characterId> [--limit N] [--json]',
    args: [{ name: 'characterId', required: true, summary: 'The character id' }],
    flags: [
      { name: 'limit', type: 'integer', min: 1, max: 200, value: 'n', summary: 'Recent memories to sample (default 50). Costs embedding calls, up to about 7 per row' },
      json,
    ],
    effect: 'read',
    needsServer: 'always',
    examples: ['quilltap anchor-probe <characterId> --instance Sandbox', 'quilltap anchor-probe <characterId> --limit 20 --instance Sandbox'],
    handler: ['anchor-probe-command', 'anchorProbe'],
  },
];
