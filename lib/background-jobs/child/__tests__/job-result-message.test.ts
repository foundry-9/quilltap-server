/**
 * Every result the job child sends names the attempt it ran (#412).
 *
 * The dispatcher compares a result's `attempts` with the attempt it is
 * tracking: a result from an older attempt that outlived a requeue must not
 * drop the live attempt's tracking or change the row. The field was optional
 * on the message and the child never sent it, so the parent always fell back
 * to the attempt it tracked and could not tell a stale result from a live one.
 */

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

describe('the child sends every result through it', () => {
  it('child-entry builds no job-result message by hand', () => {
    const fs = jest.requireActual<typeof import('fs')>('fs');
    const path = jest.requireActual<typeof import('path')>('path');
    const source = fs.readFileSync(path.join(__dirname, '..', 'child-entry.ts'), 'utf8');

    expect(source).not.toMatch(/type:\s*'job-result'/);
    expect(source).toMatch(/buildJobResultMessage\(job,/);
  });
});
