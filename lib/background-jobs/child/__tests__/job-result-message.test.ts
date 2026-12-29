/**
 * Every result the job child sends names the attempt it ran (#412).
 *
 * The dispatcher compares a result's `attempts` with the attempt it is
 * tracking: a result from an older attempt that outlived a requeue must not
 * drop the live attempt's tracking or change the row. The field was optional
 * on the message and the child never sent it, so the parent always fell back
 * to the attempt it tracked and could not tell a stale result from a live one.
 */

import { defineFence } from '../../../../__tests__/helpers/fence';
import { buildJobResultMessage } from '../job-result-message';

const job = { id: 'job-7', attempts: 3 };

describe('buildJobResultMessage', () => {
  it('echoes the dispatched attempt on a success', () => {
    const writes = [{ method: 'memories.create', args: [{ id: 'm1' }] }];

    expect(buildJobResultMessage(job, { ok: true, writes, result: { summary: 'done' } })).toEqual({
      type: 'job-result',
      jobId: 'job-7',
      attempts: 3,
      ok: true,
      writes,
      result: { summary: 'done' },
    });
  });

  it('echoes the dispatched attempt on a failure, with the error', () => {
    expect(
      buildJobResultMessage(job, { ok: false, writes: [], error: { message: 'handler threw', stack: 'at x' } }),
    ).toEqual({
      type: 'job-result',
      jobId: 'job-7',
      attempts: 3,
      ok: false,
      writes: [],
      error: { message: 'handler threw', stack: 'at x' },
    });
  });

  it('carries attempt 0 (a first run) rather than dropping it', () => {
    const message = buildJobResultMessage({ id: 'job-8', attempts: 0 }, { ok: true, writes: [] });

    expect(message).toHaveProperty('attempts', 0);
    expect(message).not.toHaveProperty('result');
    expect(message).not.toHaveProperty('error');
  });
});

defineFence({
  name: 'a job-result message is built in one place',
  door: "`buildJobResultMessage` (lib/background-jobs/child/job-result-message.ts), which echoes the job's attempt",
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/child/child-entry.ts'],
  find: /\btype:\s*(['"`])job-result\1/,
  allowed: {
    'lib/background-jobs/child/job-result-message.ts': 'the one builder of the message',
    'lib/background-jobs/ipc-types.ts': 'the type of the message',
  },
  catches: ["trySend({ type: 'job-result', jobId: job.id, ok: true, writes: [] });"],
  passes: ['trySend(buildJobResultMessage(job, { ok: true, writes: [] }));', "switch (message.type) { case 'job-result': return handle(message); }"],
});

// The allowance must still match, so this also says that the child does send through the builder.
defineFence({
  name: 'the job child has one sender of results',
  door: '`sendJobResult` in lib/background-jobs/child/child-entry.ts',
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/child/child-entry.ts'],
  find: /(?<!function )\bbuildJobResultMessage\(/,
  allowed: { 'lib/background-jobs/child/child-entry.ts#sendJobResult': 'the one sender of every result' },
  catches: ['trySend(buildJobResultMessage(job, { ok: true, writes: [] }));'],
  passes: ['sendJobResult(job, true, writes);'],
});
