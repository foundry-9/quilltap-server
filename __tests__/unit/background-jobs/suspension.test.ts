/**
 * `withJobsSuspended` holds the job processor and the interval schedulers
 * around a wipe, under a name of its own, and lets go however the work ends.
 */

import { JobsStillRunningError, withJobsSuspended } from '@/lib/background-jobs/suspension';
import { resumeProcessor, suspendProcessor } from '@/lib/background-jobs/host/processor-host';
import { resumeIntervalSchedulers, suspendIntervalSchedulers } from '@/lib/background-jobs/interval-scheduler';

jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  suspendProcessor: jest.fn(async () => true),
  resumeProcessor: jest.fn(),
}));
jest.mock('@/lib/background-jobs/interval-scheduler', () => ({
  suspendIntervalSchedulers: jest.fn(async () => undefined),
  resumeIntervalSchedulers: jest.fn(),
}));

const holders = (fn: unknown) => jest.mocked(fn as (holder: string) => unknown).mock.calls.map(([holder]) => holder);

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(suspendProcessor).mockResolvedValue(true);
  jest.mocked(resumeProcessor).mockImplementation(() => undefined);
});

it('runs the work with both held, answers what it answered, and releases both', async () => {
  const answer = await withJobsSuspended('restore', async () => {
    expect(suspendProcessor).toHaveBeenCalledTimes(1);
    expect(suspendIntervalSchedulers).toHaveBeenCalledTimes(1);
    expect(resumeProcessor).not.toHaveBeenCalled();
    expect(resumeIntervalSchedulers).not.toHaveBeenCalled();
    return 'done';
  });

  expect(answer).toBe('done');
  const [holder] = holders(suspendProcessor);
  expect(holder).toMatch(/^restore:/);
  for (const fn of [suspendIntervalSchedulers, resumeProcessor, resumeIntervalSchedulers]) {
    expect(holders(fn)).toEqual([holder]);
  }
});

it('names each hold differently, so two wipes cannot release each other', async () => {
  await Promise.all([withJobsSuspended('delete-data', async () => 1), withJobsSuspended('delete-data', async () => 2)]);
  expect(new Set(holders(suspendProcessor)).size).toBe(2);
});

it('releases both when the work fails, with the error it threw', async () => {
  await expect(withJobsSuspended('restore', async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
  expect(resumeProcessor).toHaveBeenCalledTimes(1);
  expect(resumeIntervalSchedulers).toHaveBeenCalledTimes(1);
});

it.each([
  // What the host answers when the job child has not closed after SIGKILL.
  ['the job child will not go', () => jest.mocked(suspendProcessor).mockResolvedValue(false), JobsStillRunningError],
  ['stopping them fails', () => jest.mocked(suspendProcessor).mockRejectedValue(new Error('no')), 'no'],
])('does not begin the work when %s', async (_when, arrange, expected) => {
  arrange();
  const work = jest.fn(async () => undefined);
  await expect(withJobsSuspended('restore', work)).rejects.toThrow(expected);
  expect(work).not.toHaveBeenCalled();
  expect(resumeProcessor).toHaveBeenCalledTimes(1);
  expect(resumeIntervalSchedulers).toHaveBeenCalledTimes(1);
});

it('does not report finished work as failed when the queue will not start again', async () => {
  jest.mocked(resumeProcessor).mockImplementation(() => { throw new Error('fork failed'); });
  await expect(withJobsSuspended('delete-data', async () => 'wiped')).resolves.toBe('wiped');
  expect(resumeIntervalSchedulers).toHaveBeenCalledTimes(1);
});
