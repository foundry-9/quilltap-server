/**
 * The writes that travel at once (`travelsAtOnce` in `SPECIAL_WRITES`): the job
 * child sends them to the parent as they are made, so a job that throws does
 * not lose the record of what it paid for (L062, L072).
 *
 * The gate is here: a usage count or a failure mark that the child would put in
 * the job's batch fails it. What the databases hold afterwards is in
 * `__tests__/integration/lib/background-jobs/always-writes.integration.test.ts`.
 */

import { runWithJobScope, flushPendingWrites, wrapForJobChild } from '@/lib/background-jobs/child/child-repositories-proxy';
import { isChildToParentMessage, type ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { classifyRepositoryMethod, SPECIAL_WRITES, travelsAtOnce } from '@/lib/repositories/method-classification';

const container = jest
  .requireActual<typeof import('@/lib/database/repositories')>('@/lib/database/repositories')
  .createRepositories();

/** Every method of the live container, its bases' included, as `<repoKey>.<methodName>`. */
const methods: string[] = Object.entries(container).flatMap(([repoKey, repo]) => {
  const names = new Set<string>();
  for (let proto = Object.getPrototypeOf(repo); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (typeof Object.getOwnPropertyDescriptor(proto, name)?.value === 'function') names.add(name);
    }
  }
  return [...names].map((name) => `${repoKey}.${name}`);
});

/** By its name, a method that records a cost, a use, a refusal or a failure. */
const records = (fqn: string): boolean =>
  /\.(?:mark\w*Failed|(?:add|increment|record)\w*(?:Usage|Cost|RefusalCount))$/.test(fqn);

/** What becomes of a call to `fqn` in the job child. */
async function inChild(fqn: string, args: unknown[] = ['id-1']) {
  const [repoKey, name] = fqn.split('.');
  const sent: ChildWritePayload[] = [];
  return runWithJobScope('job-1', async () => {
    const repo = (wrapForJobChild(container) as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[repoKey];
    let refused = false;
    try {
      await repo[name](...args);
    } catch {
      refused = true;
    }
    return { sent, refused, batch: flushPendingWrites() };
  }, undefined, (write) => sent.push(write));
}

describe('a record is never in the batch', () => {
  const found = methods.filter(records).sort();

  it('finds the ones there are', () => {
    expect(found).toEqual(expect.arrayContaining([
      'backgroundJobs.markFailed', 'chats.addCallUsage', 'chats.addEstimatedCost', 'chats.incrementModerationRefusalCount',
      'connections.incrementUsage', 'connections.recordApiKeyUsage', 'embeddingStatus.markAsFailed',
    ]));
  });

  // Add a new one to SPECIAL_WRITES (lib/repositories/method-classification.ts).
  it.each(found)('%s is sent at once, or the child may not call it', async (fqn) => {
    const { sent, refused, batch } = await inChild(fqn);
    expect(batch).toEqual([]);
    expect(refused || sent.length === 1).toBe(true);
  });

  it.each(['embeddingStatus.markAsEmbedded', 'chats.addMessage', 'wardrobeWear.incrementWears', 'constructor'])(
    '%s is not taken for one', (fqn) => { expect(records(fqn)).toBe(false); });
});

describe('SPECIAL_WRITES', () => {
  it.each(Object.keys(SPECIAL_WRITES))('%s is a write that exists', (fqn) => {
    expect(methods).toContain(fqn);
    const [repoKey, name] = fqn.split('.');
    expect(classifyRepositoryMethod(repoKey, name)).toBe('write');
  });

  it('answers for a name it does not hold, one that every object has included', () => {
    expect(travelsAtOnce('chats.update')).toBe(false);
    expect(travelsAtOnce('constructor')).toBe(false);
  });
});

describe('the child side', () => {
  it('sends the write as it was made, with the id the caller was given', async () => {
    const sent: ChildWritePayload[] = [];
    const made = await runWithJobScope('job-1', async () => {
      const row = await wrapForJobChild(container).llmLogs.create({ type: 'CHAT_MESSAGE' } as never);
      // On its way before the handler has done anything else.
      expect(sent).toHaveLength(1);
      return row;
    }, undefined, (write) => sent.push(write));

    expect(sent).toEqual([{ method: 'llmLogs.create', args: [{ type: 'CHAT_MESSAGE' }, { id: made.id }] }]);
  });

  it('still sends one that is made after the job is done or has failed', async () => {
    for (const fails of [false, true]) {
      const sent: ChildWritePayload[] = [];
      let late: Promise<unknown> = Promise.resolve();
      await runWithJobScope('job-1', async () => {
        late = new Promise((resolve) => setTimeout(resolve, 5))
          .then(() => wrapForJobChild(container).chats.addEstimatedCost('chat-1', 0.02));
        flushPendingWrites();
        if (fails) throw new Error('the handler threw');
      }, undefined, (write) => sent.push(write)).catch(() => undefined);
      await late;
      expect(sent).toEqual([{ method: 'chats.addEstimatedCost', args: ['chat-1', 0.02] }]);
    }
  });

  it('says so when there is no way to send it, and never puts it in the batch', async () => {
    await runWithJobScope('job-1', async () => {
      expect(() => wrapForJobChild(container).chats.addEstimatedCost('chat-1', 0.02)).toThrow(/chats\.addEstimatedCost/);
      expect(flushPendingWrites()).toEqual([]);
    });
  });

  it('is a message the parent accepts', () => {
    expect(isChildToParentMessage({ type: 'always-write', jobId: 'job-1', write: { method: 'llmLogs.create', args: [] } })).toBe(true);
  });
});
