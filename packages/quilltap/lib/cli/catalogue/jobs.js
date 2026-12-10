'use strict';

/** `quilltap jobs`: the background job queue (spec 4.17 CLI surface, §5.8). */

module.exports = [
  {
    name: 'jobs',
    group: 'data',
    summary: 'The background job queue',
    examples: ['quilltap jobs ls --instance Sandbox', 'quilltap jobs ls --status DEAD,FAILED --limit 1 --instance Sandbox'],
  },
  {
    name: 'jobs ls',
    summary: 'Background jobs, newest first',
    grammar: '[--status <S[,S]>|all] [--type <type>] [--since <time>]',
    details:
      'Without --status, every job but the COMPLETED ones. States: PENDING, PROCESSING, COMPLETED, FAILED, DEAD, ' +
      'PAUSED, HELD (waiting for its chat\'s next turn); several separated by commas, or all. With --json, each job is { id, type, status, attempts, ' +
      'maxAttempts, lastError, createdAt, completedAt }.',
    flags: [
      { name: 'status', type: 'string', value: 'S[,S]|all', complete: { values: ['all', 'PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'DEAD', 'PAUSED', 'HELD'], comma: true }, summary: 'Only jobs in these states (default: all but COMPLETED)' },
      { name: 'type', type: 'string', value: 'type', summary: 'Only jobs of this type (MEMORY_EXTRACTION, …)' },
      { name: 'since', type: 'time', value: 'time', summary: 'Only jobs created at or after this time' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'JobList',
    examples: [
      'quilltap jobs ls --instance Sandbox',
      'quilltap jobs ls --status DEAD,FAILED --limit 1 --json --instance Sandbox',
      'quilltap jobs ls --status all --type MEMORY_EXTRACTION --since today --instance Sandbox',
    ],
    handler: ['jobs-commands', 'ls'],
  },
  {
    name: 'jobs show',
    summary: 'One job in full, its payload parsed',
    grammar: '<id|prefix>',
    details: 'Takes the whole id or its first characters; a prefix that several jobs share exits 4 with the candidates.',
    args: [{ name: 'job', required: true, summary: 'A job id or the start of one' }],
    effect: 'read',
    needsServer: 'never',
    output: 'JobShow',
    examples: ['quilltap jobs show 3f2a --instance Sandbox'],
    handler: ['jobs-commands', 'show'],
  },
  {
    // A follow-up (§5.8): kept out of help until the server has a retry
    // action, and refused with NOT_AVAILABLE when run.
    name: 'jobs retry',
    hidden: true,
    summary: 'Queue a failed job again (not available yet)',
    grammar: '<id>',
    args: [{ name: 'job', required: true, summary: 'A job id' }],
    effect: 'write',
    needsServer: 'always',
    output: 'NotAvailable',
    examples: ['quilltap jobs retry <job-id> --instance Sandbox'],
    handler: ['jobs-commands', 'retry'],
  },
];
