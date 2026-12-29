/**
 * @jest-environment node
 *
 * The turn on a database connection (`lib/database/connection-turn.ts`), and
 * the door through which the job dispatcher's own queue writes take one.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = () => logger;
  return { logger };
});

import ts from 'typescript';

import {
  LONG_TURN_MS,
  nextEventLoopTurn,
  outsideConnectionTurn,
  withConnectionTurn,
} from '@/lib/database/connection-turn';
import { logger } from '@/lib/logger';
import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../../helpers/fence';

/** A promise and the function that settles it. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const opened = new Promise<void>(resolve => { open = resolve; });
  return { opened, open };
}

describe('withConnectionTurn', () => {
  it('runs one at a time, in the order asked for', async () => {
    const seen: string[] = [];
    const first = gate();
    const turns = [
      withConnectionTurn('main', 'one', async () => { seen.push('one in'); await first.opened; seen.push('one out'); }),
      withConnectionTurn('main', 'two', async () => { seen.push('two in'); await nextEventLoopTurn(); seen.push('two out'); }),
      withConnectionTurn('main', 'three', async () => { seen.push('three in'); }),
    ];
    await nextEventLoopTurn();
    expect(seen).toEqual(['one in']);
    first.open();
    await Promise.all(turns);
    expect(seen).toEqual(['one in', 'one out', 'two in', 'two out', 'three in']);
  });

  it('answers what the work answers, and drops no request of many', async () => {
    const answers = await Promise.all(
      Array.from({ length: 500 }, (_, i) => withConnectionTurn('main', `turn ${i}`, async () => i)),
    );
    expect(answers).toEqual(Array.from({ length: 500 }, (_, i) => i));
  });

  it('a nested turn on the same database runs at once, however deep', async () => {
    const answer = await withConnectionTurn('main', 'outer', () =>
      withConnectionTurn('mountIndex', 'between', () =>
        withConnectionTurn('main', 'inner', async () => 'joined')));
    expect(answer).toBe('joined');
  });

  it('work a finished holder left behind waits its turn', async () => {
    const seen: string[] = [];
    const leftBehind = gate();
    const second = gate();
    let left: Promise<void> | undefined;
    await withConnectionTurn('main', 'holder', async () => {
      left = leftBehind.opened.then(() => withConnectionTurn('main', 'left behind', async () => { seen.push('left behind'); }));
    });
    const next = withConnectionTurn('main', 'next', async () => { await second.opened; seen.push('next'); });
    leftBehind.open();
    await nextEventLoopTurn();
    expect(seen).toEqual([]);
    second.open();
    await Promise.all([next, left]);
    expect(seen).toEqual(['next', 'left behind']);
  });

  it('a failed holder answers its own caller and does not jam the next', async () => {
    const failing = withConnectionTurn('main', 'fails', async () => { throw new Error('disk full'); });
    const next = withConnectionTurn('main', 'next', async () => 'ran');
    await expect(failing).rejects.toThrow('disk full');
    await expect(next).resolves.toBe('ran');
    const thrownAtOnce = withConnectionTurn('main', 'throws', () => { throw new Error('at once'); });
    await expect(thrownAtOnce).rejects.toThrow('at once');
    await expect(withConnectionTurn('main', 'after', async () => 'ran')).resolves.toBe('ran');
  });

  it('the databases do not wait for each other', async () => {
    const held = gate();
    const main = withConnectionTurn('main', 'main', () => held.opened);
    await expect(withConnectionTurn('mountIndex', 'mount index', async () => 'ran')).resolves.toBe('ran');
    await expect(withConnectionTurn('llmLogs', 'logs', async () => 'ran')).resolves.toBe('ran');
    held.open();
    await main;
  });

  it('turns nest in the order main, mount index, LLM logs, and no other', async () => {
    await expect(withConnectionTurn('main', 'a', () =>
      withConnectionTurn('mountIndex', 'b', () =>
        withConnectionTurn('llmLogs', 'c', async () => 'in order')))).resolves.toBe('in order');

    await expect(withConnectionTurn('mountIndex', 'the index', () =>
      withConnectionTurn('main', 'the rows', async () => 'never')))
      .rejects.toThrow(/"the rows" asked for a turn on the main connection while "the index" holds the mountIndex one/);
    await expect(withConnectionTurn('llmLogs', 'the logs', () =>
      withConnectionTurn('mountIndex', 'the index', async () => 'never'))).rejects.toThrow(/nest in the order/);
    // The refusal let go of what was held.
    await expect(withConnectionTurn('mountIndex', 'after', async () => 'ran')).resolves.toBe('ran');
  });

  it('work started outside the turn waits for it, and may ask for an earlier database', async () => {
    const seen: string[] = [];
    let started: Promise<void> | undefined;
    let onMain: Promise<string> | undefined;
    await withConnectionTurn('mountIndex', 'holder', async () => {
      started = outsideConnectionTurn(() => withConnectionTurn('mountIndex', 'started', async () => { seen.push('started'); }));
      onMain = outsideConnectionTurn(() => withConnectionTurn('main', 'claim', async () => 'claimed'));
      await nextEventLoopTurn();
      seen.push('holder');
    });
    await started;
    expect(seen).toEqual(['holder', 'started']);
    await expect(onMain).resolves.toBe('claimed');
  });

  describe('a turn held for a long time', () => {
    const warnings = (): unknown[] =>
      jest.mocked(logger.warn).mock.calls.filter(([message]) => String(message).includes('held for a long time'));

    beforeEach(() => jest.mocked(logger.warn).mockClear());
    afterEach(() => jest.useRealTimers());

    it('is logged by name while it is still held', async () => {
      jest.useFakeTimers();
      const held = gate();
      const turn = withConnectionTurn('main', 'the slow one', () => held.opened);
      await jest.advanceTimersByTimeAsync(LONG_TURN_MS - 1);
      expect(warnings()).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(warnings()).toEqual([[expect.any(String), expect.objectContaining({ who: 'the slow one', target: 'main' })]]);
      held.open();
      await turn;
      expect(warnings()).toHaveLength(1);
    });

    it('is logged at the end when it never let the event loop go', async () => {
      const now = jest.spyOn(Date, 'now');
      const start = Date.now();
      now.mockReturnValue(start);
      try {
        await withConnectionTurn('main', 'the busy one', async () => { now.mockReturnValue(start + LONG_TURN_MS); });
      } finally {
        now.mockRestore();
      }
      expect(warnings()).toEqual([[expect.any(String), expect.objectContaining({ who: 'the busy one', heldMs: LONG_TURN_MS })]]);
    });
  });
});

// The claim, the outcomes and the sweeps are the dispatcher's alone, and it
// makes each in a turn: made bare, one can be undone with another job's writes.
// No other class has methods of these names, so whose they are is not asked.
const QUEUE_METHODS = new Set([
  'claimNextJob', 'markCompleted', 'markFailed', 'returnToQueue', 'resetAllProcessingJobs', 'resetStuckJobs',
]);
/** The functions elsewhere that write for the dispatcher. To declare, import or export one is not a write. */
const QUEUE_FUNCTIONS = new Set(['normalizeJobPriorities', 'reconcileFailedAutonomousTurn']);
const QUEUE_WRITES = [...QUEUE_METHODS, ...QUEUE_FUNCTIONS];

/** The queue write that `node` reaches for, called at once or taken for later. */
function queueWriteAt(node: ts.Node): boolean {
  // `jobs.markFailed`, `m.normalizeJobPriorities`
  if (ts.isPropertyAccessExpression(node)) return QUEUE_WRITES.includes(node.name.text);
  // `jobs['markFailed']`
  if (ts.isElementAccessExpression(node)) {
    return ts.isStringLiteralLike(node.argumentExpression) && QUEUE_WRITES.includes(node.argumentExpression.text);
  }
  // `const { markFailed } = jobs`, renamed or not
  if (ts.isBindingElement(node)) {
    const name = node.propertyName ?? node.name;
    return (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && QUEUE_METHODS.has(name.text);
  }
  // `normalizeJobPriorities()`
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && QUEUE_FUNCTIONS.has(node.expression.text);
}

/**
 * Each queue write that is not inside `inQueueTurn(…)`. One other place is
 * right: the completion handed to `applyWritesAtomically`, which makes it the
 * first statement of the job's own transaction, under the same turn.
 */
function bareQueueWrites(file: FenceFile): Hit[] {
  if (!QUEUE_WRITES.some(name => file.text.includes(name))) return [];
  const source = file.ast();
  const found: Hit[] = [];
  const inTurn = (node: ts.Node): boolean => {
    for (let p = node.parent; p; p = p.parent) {
      if (!ts.isCallExpression(p) || !ts.isIdentifier(p.expression)) continue;
      if (p.expression.text === 'inQueueTurn') return true;
      if (p.expression.text === 'applyWritesAtomically' && node.getText(source).endsWith('markCompleted')) return true;
    }
    return false;
  };
  const visit = (node: ts.Node): void => {
    if (queueWriteAt(node) && !inTurn(node)) {
      const at = node.getStart(source);
      found.push({ ...hitAt(file, at, node.end - at), within: enclosingFunction(file, at) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

defineFence({
  name: 'queue writes outside a turn',
  door: 'inQueueTurn (lib/background-jobs/host/job-dispatcher.ts)',
  roots: ['lib', 'server'],
  sees: [
    'lib/background-jobs/host/job-dispatcher.ts',
    'lib/background-jobs/queue-service.ts',
    'lib/services/chat-message/autonomous-room.service.ts',
    'server/main.ts',
  ],
  find: bareQueueWrites,
  allowed: {
    'lib/database/repositories/background-jobs.repository.ts': 'the class that has them; its orphan reset calls its own markFailed',
  },
  catches: [
    'await repos.backgroundJobs.claimNextJob()',
    'const jobs = repos.backgroundJobs; jobs.markFailed(id)',
    'const { markFailed } = repos.backgroundJobs; markFailed(id)',
    'const { markFailed: fail } = repos.backgroundJobs; fail(id)',
    "await repos.backgroundJobs['returnToQueue'](id, 1)",
    'run(jobs.resetAllProcessingJobs)',
    'await normalizeJobPriorities()',
    "import('../queue-service').then(m => m.normalizeJobPriorities())",
    'await reconcileFailedAutonomousTurn(payload, reason)',
    'await applyWritesAtomically(id, writes, type, chatId, () => repos.backgroundJobs.markFailed(id, reason, 1))',
  ],
  passes: [
    "await inQueueTurn('claim', () => repos.backgroundJobs.claimNextJob())",
    "await inQueueTurn('re-rank waiting jobs', () => m.normalizeJobPriorities())",
    'await applyWritesAtomically(id, writes, type, chatId, async () => (await repos.backgroundJobs.markCompleted(id, 1)) !== null)',
    'export async function normalizeJobPriorities(): Promise<number> { return 0 }',
    "const { reconcileFailedAutonomousTurn } = await import('./autonomous-room.service')",
    "const PARENT_ONLY = ['backgroundJobs.markFailed']",
    'await resetStuckJobs()',
  ],
});

defineFence({
  name: 'the queue turn',
  door: "the dispatcher's own functions: the claim, the outcomes and the sweeps are its alone",
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/host/job-dispatcher.ts', 'server/main.ts'],
  find: /\binQueueTurn\b/,
  allowed: { 'lib/background-jobs/host/job-dispatcher.ts': 'the door itself' },
  catches: ["await inQueueTurn('claim', () => repos.backgroundJobs.claimNextJob())"],
  passes: ["await withConnectionTurn('main', 'claim', claim)"],
});

defineFence({
  name: 'a batch applied without a claim',
  door: 'handleChildJobResult, which completes the job in the transaction of its writes',
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/host/job-dispatcher.ts', 'server/main.ts'],
  find: /\bapplyWritesUnsafe\b/,
  allowed: { 'lib/background-jobs/host/job-dispatcher.ts': 'where it is made, for tests of the apply itself' },
  catches: ["await applyWritesUnsafe(job.id, writes, job.type)"],
  passes: ['await handleChildJobResult(message)'],
});

defineFence({
  name: 'a host call answered without a claim',
  door: 'dispatchHostRpc, which asks first whether the job still holds its row',
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/host/host-rpc-dispatcher.ts', 'lib/background-jobs/host/processor-host.ts'],
  find: /\bdispatchHostRpcUnsafe\b/,
  allowed: { 'lib/background-jobs/host/host-rpc-dispatcher.ts': 'where it is made, for tests of the methods themselves' },
  catches: ['.then(() => dispatchHostRpcUnsafe(msg))'],
  passes: ['.then(() => dispatchHostRpc(msg))'],
});
