/**
 * The engine behind the Library's Search & Replace: it hands each handler
 * only the classes that were asked for, answers in the catalogue's order,
 * turns a class that cannot be read into a reported failure rather than a
 * failed run, publishes progress, and refuses a second run while one is going.
 */

import {
  executeGlobalReplace,
  isGlobalReplaceRunning,
  previewGlobalReplace,
  ReplaceInProgressError,
} from '@/lib/search-replace/global/engine';
import { REPLACE_HANDLERS } from '@/lib/search-replace/global/registry';
import {
  getGlobalReplaceStatus,
  requestGlobalReplaceStop,
  resetReplaceRunLockForTests,
  withScopedReplace,
} from '@/lib/search-replace/run-lock';
import {
  __resetOperationProgressForTests,
  subscribeOperationProgress,
} from '@/lib/progress/operation-progress';
import type { GlobalReplaceRequest, TargetOutcome, TargetPreview } from '@/lib/search-replace/types';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';
import { failedRead } from '../../../helpers/failed-read';

jest.mock('@/lib/logger', () => {
  const make = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => make()),
  });
  return { logger: make() };
});
jest.mock('@/lib/search-replace/global/registry', () => ({
  REPLACE_HANDLERS: [
    { ids: ['messages', 'staff-messages'], scan: jest.fn(), apply: jest.fn() },
    { ids: ['memories'], scan: jest.fn(), apply: jest.fn() },
    { ids: ['documents', 'atlas'], scan: jest.fn(), apply: jest.fn() },
  ],
}));

const [messages, memories, documents] = REPLACE_HANDLERS as unknown as Array<{
  ids: ReplaceTargetId[];
  scan: jest.Mock;
  apply: jest.Mock;
}>;

const preview = (id: ReplaceTargetId, records = 1, occurrences = 2): TargetPreview => ({
  id, records, occurrences, samples: [], notes: [],
});
const outcome = (id: ReplaceTargetId, recordsChanged = 1, occurrences = 2): TargetOutcome => ({
  id, recordsChanged, occurrences, reembedded: 0, reembedQueued: 0, errors: [], errorCount: 0, notes: [],
});

const request = (targets: ReplaceTargetId[], extra: Partial<GlobalReplaceRequest> = {}): GlobalReplaceRequest => ({
  searchText: 'Old Town',
  replaceText: 'New Town',
  caseSensitive: true,
  wholeWord: true,
  targets,
  ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  __resetOperationProgressForTests();
  resetReplaceRunLockForTests();
});

describe('previewGlobalReplace', () => {
  it('asks only the handlers whose classes are wanted, and answers in catalogue order', async () => {
    documents.scan.mockResolvedValue([preview('documents', 3, 4), preview('atlas', 1, 1)]);
    messages.scan.mockResolvedValue([preview('messages', 5, 9)]);

    const result = await previewGlobalReplace(request(['atlas', 'documents', 'messages']), 'user-1');

    expect(memories.scan).not.toHaveBeenCalled();
    const wanted = messages.scan.mock.calls[0][1] as Set<ReplaceTargetId>;
    expect([...wanted].sort()).toEqual(['atlas', 'documents', 'messages']);
    expect(result.targets.map((t) => t.id)).toEqual(['messages', 'documents', 'atlas']);
    expect(result.totalRecords).toBe(9);
    expect(result.totalOccurrences).toBe(14);
  });

  it('names a class in which a read failed, though the handler took it for nothing', async () => {
    messages.scan.mockImplementation(async () => { await failedRead([]); return [preview('messages', 0, 0)]; });
    memories.scan.mockResolvedValue([preview('memories')]);
    const { targets } = await previewGlobalReplace(request(['messages', 'memories']), 'user-1');
    expect(targets.map((t) => [t.id, t.notes.join()])).toEqual([
      ['messages', expect.stringContaining('could not be searched')],
      ['memories', ''],
    ]);
  });

  it('builds the matcher from the request', async () => {
    messages.scan.mockResolvedValue([preview('messages')]);
    await previewGlobalReplace(request(['messages'], { caseSensitive: false, wholeWord: false }), 'user-1');
    const run = messages.scan.mock.calls[0][0];
    expect(run.userId).toBe('user-1');
    expect(run.matcher.options).toEqual({ caseSensitive: false, wholeWord: false });
    expect(run.matcher.replace('old townsfolk').text).toBe('New Townsfolk');
  });

  it('answers zero with a note for a class that could not be searched', async () => {
    messages.scan.mockRejectedValue(new Error('disk on fire'));
    memories.scan.mockResolvedValue([preview('memories', 2, 2)]);

    const result = await previewGlobalReplace(request(['messages', 'staff-messages', 'memories']), 'user-1');

    expect(result.targets.map((t) => t.id)).toEqual(['messages', 'staff-messages', 'memories']);
    expect(result.targets[0]).toMatchObject({ records: 0, occurrences: 0 });
    expect(result.targets[0].notes[0]).toContain('disk on fire');
    expect(result.totalRecords).toBe(2);
  });
});

describe('executeGlobalReplace', () => {
  it('runs the handlers in registry order and totals what they report', async () => {
    const order: string[] = [];
    messages.apply.mockImplementation(async () => { order.push('messages'); return [outcome('messages', 4, 6)]; });
    memories.apply.mockImplementation(async () => { order.push('memories'); return [{ ...outcome('memories', 2, 2), errorCount: 1, errors: ['x'] }]; });
    documents.apply.mockImplementation(async () => { order.push('documents'); return [outcome('documents', 1, 1)]; });

    const result = await executeGlobalReplace(request(['documents', 'memories', 'messages']), 'user-1');

    expect(order).toEqual(['messages', 'memories', 'documents']);
    expect(result.targets.map((t) => t.id)).toEqual(['messages', 'memories', 'documents']);
    expect(result.totalRecordsChanged).toBe(7);
    expect(result.totalOccurrences).toBe(9);
    expect(result.totalErrors).toBe(1);
    expect(isGlobalReplaceRunning()).toBe(false);
  });

  it('reports a class that could not be started and still rewrites the rest', async () => {
    messages.apply.mockRejectedValue(new Error('could not list chats'));
    memories.apply.mockResolvedValue([outcome('memories')]);

    const result = await executeGlobalReplace(request(['messages', 'memories']), 'user-1');

    expect(result.targets[0]).toMatchObject({ id: 'messages', recordsChanged: 0, errorCount: 1 });
    expect(result.targets[0].errors[0]).toContain('could not list chats');
    expect(result.targets[1]).toMatchObject({ id: 'memories', recordsChanged: 1 });
    expect(isGlobalReplaceRunning()).toBe(false);
  });

  it('refuses a second replace while one is running', async () => {
    let release: (value: TargetOutcome[]) => void = () => {};
    messages.apply.mockReturnValue(new Promise<TargetOutcome[]>((resolve) => { release = resolve; }));

    const first = executeGlobalReplace(request(['messages']), 'user-1');
    expect(isGlobalReplaceRunning()).toBe(true);
    await expect(executeGlobalReplace(request(['messages']), 'user-1')).rejects.toBeInstanceOf(ReplaceInProgressError);

    release([outcome('messages')]);
    await first;
    expect(isGlobalReplaceRunning()).toBe(false);
    messages.apply.mockResolvedValue([outcome('messages')]);
    await expect(executeGlobalReplace(request(['messages']), 'user-1')).resolves.toBeDefined();
  });

  it('publishes a step for each handler, its progress, and a terminal done', async () => {
    const progressId = '00000000-0000-4000-8000-00000000abcd';
    messages.apply.mockImplementation(async (_run, _wanted, report) => {
      report('messages', 1, 2);
      report('messages', 2, 2);
      return [outcome('messages'), outcome('staff-messages')];
    });
    memories.apply.mockResolvedValue([outcome('memories')]);

    await executeGlobalReplace(request(['messages', 'staff-messages', 'memories'], { progressId }), 'user-1');

    const { replay, unsubscribe } = subscribeOperationProgress<{ kind: string; ts: number } & Record<string, unknown>>(progressId, () => {});
    unsubscribe();
    const kinds = replay.map((event) => event.kind);
    expect(kinds[0]).toBe('target');
    expect(kinds[kinds.length - 1]).toBe('done');
    expect(replay[0]).toMatchObject({
      targetId: 'messages',
      label: 'Messages & Staff announcements',
      index: 1,
      total: 2,
    });
    // The last record of a class always reports, whatever the throttle dropped.
    expect(replay.filter((event) => event.kind === 'progress').at(-1)).toMatchObject({
      targetId: 'messages',
      done: 2,
      total: 2,
    });
    expect(replay.find((event) => event.kind === 'target' && event.targetId === 'memories')).toMatchObject({
      index: 2,
      total: 2,
    });
  });
});

// #441: a running replace can be seen, stopped and re-attached to, and never
// runs beside the per-chat / per-character wizard.
describe('the run lock, status and stop', () => {
  it('reports the running replace, and how it ended', async () => {
    const progressId = '00000000-0000-4000-8000-0000000000aa';
    let release: (value: TargetOutcome[]) => void = () => {};
    messages.apply.mockReturnValue(new Promise<TargetOutcome[]>((resolve) => { release = resolve; }));

    const run = executeGlobalReplace(request(['messages'], { progressId }), 'user-1');
    expect(getGlobalReplaceStatus().running).toMatchObject({
      progressId,
      searchText: 'Old Town',
      replaceText: 'New Town',
      targets: ['messages'],
      stopRequested: false,
    });

    release([outcome('messages')]);
    const result = await run;
    const status = getGlobalReplaceStatus();
    expect(status.running).toBeNull();
    expect(status.last).toMatchObject({ progressId, outcome: 'completed', result, error: null });
    expect(result.stopped).toBe(false);
  });

  it('stops between classes and notes the classes it never reached', async () => {
    messages.apply.mockImplementation(async (run) => {
      expect(run.stopRequested()).toBe(false);
      expect(requestGlobalReplaceStop()).toBe(true);
      expect(run.stopRequested()).toBe(true);
      return [outcome('messages')];
    });

    const result = await executeGlobalReplace(request(['messages', 'memories']), 'user-1');

    expect(memories.apply).not.toHaveBeenCalled();
    expect(result.stopped).toBe(true);
    expect(result.targets[0].notes.join(' ')).toMatch(/Stopped part-way/);
    expect(result.targets[1]).toMatchObject({ id: 'memories', recordsChanged: 0 });
    expect(result.targets[1].notes.join(' ')).toMatch(/Not started/);
    expect(getGlobalReplaceStatus().last).toMatchObject({ outcome: 'stopped' });
  });

  it('answers false to a stop when nothing is running', () => {
    expect(requestGlobalReplaceStop()).toBe(false);
  });

  it('refuses a global replace while a wizard run is going, and the wizard while a global one is', async () => {
    let releaseScoped: () => void = () => {};
    const scoped = withScopedReplace(() => new Promise<void>((resolve) => { releaseScoped = resolve; }));
    expect(getGlobalReplaceStatus().scopedRuns).toBe(1);
    await expect(executeGlobalReplace(request(['messages']), 'user-1')).rejects.toBeInstanceOf(ReplaceInProgressError);
    releaseScoped();
    await scoped;

    let release: (value: TargetOutcome[]) => void = () => {};
    messages.apply.mockReturnValue(new Promise<TargetOutcome[]>((resolve) => { release = resolve; }));
    const run = executeGlobalReplace(request(['messages']), 'user-1');
    await expect(withScopedReplace(async () => 'never')).rejects.toBeInstanceOf(ReplaceInProgressError);
    release([outcome('messages')]);
    await run;
    await expect(withScopedReplace(async () => 'ran')).resolves.toBe('ran');
  });
});
