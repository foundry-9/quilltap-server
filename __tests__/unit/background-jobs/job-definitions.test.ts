/**
 * @jest-environment node
 *
 * The table of job definitions (`lib/background-jobs/definitions/`) says of
 * every payload field what a merge does with it. The types make it total; this
 * holds that what it says is what its rule does. A field that `fields` calls
 * replaced and `combine` forgets is one a merged request loses without a word
 * (#901, L071).
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = () => logger;
  return { logger };
});
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import {
  definitionOf,
  isMergedJob,
  JOB_DEFINITIONS,
  type JobDefinition,
  type MergedJobDefinition,
} from '@/lib/background-jobs/definitions';
import { JOB_TYPE_LANE } from '@/lib/background-jobs/job-lanes';
import type { HandlersFor, JobHandler } from '@/lib/background-jobs/handlers/registry';
import { enqueue, enqueueEmbeddingGenerateMany, enqueueMemoryExtractionBatch } from '@/lib/background-jobs/queue-service';
import { isMainPrimaryJobType } from '@/lib/background-jobs/host/write-partition';
import { JOB_PAYLOAD_SCHEMAS, type JobPayloads } from '@/lib/schemas/job-payloads';
import { BackgroundJobTypeEnum, type BackgroundJob, type BackgroundJobType } from '@/lib/schemas/job.types';
import { useFakeRepositories, type FakeRepositories } from '../../helpers/fake-repositories';
import { defineFence } from '../../helpers/fence';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Another value of one field, and what the waiting job must be for it to matter, when the sample is not that. */
interface Change<P, F extends keyof P> {
  to: Required<P>[F];
  on?: Partial<P>;
}
interface Sample<P> {
  payload: P;
  /** One for each field: a new field without a case does not compile. */
  changes: { [F in keyof Required<P>]: Change<P, F & keyof P> };
}

const slots = (top: string[]) => ({ top, bottom: [], footwear: [], accessories: [], hair: [] });
const profile = { to: 'profile-b' };
const chat = { to: 'chat-b' };

const SAMPLES: { [T in BackgroundJobType]: Sample<JobPayloads[T]> } = {
  MEMORY_EXTRACTION: {
    payload: { chatId: 'chat-a', turnOpenerMessageId: 'line-1', extractionAnchorMessageId: null, connectionProfileId: 'profile-a' },
    changes: {
      chatId: chat,
      turnOpenerMessageId: { to: null },
      extractionAnchorMessageId: { to: 'line-2' },
      extractAfterMessageId: { to: 'line-0', on: { extractionAnchorMessageId: 'line-2', backfill: true } },
      readThroughMessageIds: { to: ['line-1'] },
      putOff: { to: true },
      joinedTurn: { to: { turnOpenerMessageId: null, lineIds: ['line-2'] } },
      readThroughMessageId: { to: 'line-1' },
      connectionProfileId: profile,
      pass: { to: 'other-fold' },
      cursor: { to: 'line-9' },
      ignoreIdle: { to: true, on: { pass: 'other-fold', turnOpenerMessageId: null } },
      sceneCloseId: { to: 'close-1' },
      episodeRange: { to: { sceneCloseId: 'close-1', afterMessageId: null, throughMessageId: 'line-5', skipCharacterIds: [] } },
      backfill: { to: true, on: { pass: 'episode-fold', turnOpenerMessageId: null } },
      reread: { to: { messageIds: ['line-1'], reason: 'message-edit' } },
      foldOtherCatchup: { to: true },
      foldOtherIgnoreIdle: { to: true },
      foldEpisodeCatchup: { to: true },
    },
  },
  CONTEXT_SUMMARY: {
    payload: { chatId: 'chat-a', connectionProfileId: 'profile-a' },
    changes: { chatId: chat, connectionProfileId: profile, forceRegenerate: { to: true } },
  },
  TITLE_UPDATE: {
    payload: { chatId: 'chat-a', connectionProfileId: 'profile-a', currentInterchange: 3 },
    changes: { chatId: chat, connectionProfileId: profile, currentInterchange: { to: 5 } },
  },
  LLM_LOG_CLEANUP: { payload: {}, changes: {} },
  EMBEDDING_GENERATE: {
    payload: { entityType: 'MEMORY', entityId: 'entity-a', profileId: 'profile-a' },
    changes: {
      entityType: { to: 'HELP_DOC' }, entityId: { to: 'entity-b' }, characterId: { to: 'character-b' },
      profileId: profile, chatId: chat,
    },
  },
  EMBEDDING_REFIT: { payload: { profileId: ID(1) }, changes: { profileId: { to: ID(2) }, triggerReindex: { to: false } } },
  EMBEDDING_REINDEX_ALL: { payload: { profileId: ID(1) }, changes: { profileId: { to: ID(2) }, scope: { to: 'mismatched-dim' } } },
  EMBEDDING_REAPPLY_PROFILE: { payload: { profileId: ID(1) }, changes: { profileId: { to: ID(2) } } },
  STORY_BACKGROUND_GENERATION: {
    payload: { chatId: 'chat-a', imageProfileId: 'profile-a', characterIds: ['character-a'] },
    changes: {
      chatId: chat, imageProfileId: profile, characterIds: { to: ['character-a', 'character-b'] },
      sceneContext: { to: 'A lamp-lit quay' }, projectId: { to: 'project-b' }, forceUncensored: { to: true },
      excludeImageProfileIds: { to: ['profile-c'], on: { forceUncensored: true } },
    },
  },
  CHAT_DANGER_CLASSIFICATION: {
    payload: { chatId: 'chat-a', connectionProfileId: 'profile-a' },
    changes: { chatId: chat, connectionProfileId: profile },
  },
  SCENE_STATE_TRACKING: {
    payload: { chatId: 'chat-a', characterIds: ['character-a'], connectionProfileId: 'profile-a' },
    changes: { chatId: chat, characterIds: { to: ['character-b'] }, connectionProfileId: profile },
  },
  CHARACTER_AVATAR_GENERATION: {
    payload: { chatId: 'chat-a', characterId: 'character-a', imageProfileId: 'profile-a' },
    changes: {
      chatId: chat, characterId: { to: 'character-b' }, imageProfileId: profile,
      equippedSlotsOverride: { to: slots([ID(3)]) }, force: { to: true }, awaitingTurn: { to: true },
    },
  },
  WARDROBE_ITEM_IMAGE_GENERATION: {
    payload: { chatId: 'chat-a', characterId: 'character-a', itemId: 'item-a' },
    changes: { chatId: chat, characterId: { to: 'character-b' }, itemId: { to: 'item-b' } },
  },
  CONVERSATION_RENDER: { payload: { chatId: ID(1) }, changes: { chatId: { to: ID(2) }, fullReembed: { to: true } } },
  MEMORY_MAINTENANCE: {
    payload: { characterId: 'character-a', phases: ['demote'], reason: 'scheduled', exemptPhases: [] },
    changes: {
      characterId: { to: 'character-b' }, phases: { to: ['retire'] }, reason: { to: 'manual' },
      exemptPhases: { to: ['demote'] }, settings: { to: { consolidation: { clusterThreshold: 0.5 }, cap: 10 } },
    },
  },
  MEMORY_REGENERATE_CHAT: {
    payload: { chatId: 'chat-a', connectionProfileId: 'profile-a' },
    changes: { chatId: chat, connectionProfileId: profile },
  },
  MEMORY_REGENERATE_ALL: {
    payload: { standardProfileId: 'profile-a', dangerousProfileId: 'profile-a' },
    changes: { standardProfileId: profile, dangerousProfileId: profile },
  },
  WARDROBE_OUTFIT_ANNOUNCEMENT: {
    payload: { chatId: 'chat-a', characterId: 'character-a' },
    changes: { chatId: chat, characterId: { to: 'character-b' } },
  },
  AUTONOMOUS_ROOM_TURN: { payload: { chatId: 'chat-a', runId: 'run-a' }, changes: { chatId: chat, runId: { to: 'run-b' } } },
  AUTONOMOUS_ROOM_SCHEDULE_TICK: { payload: {}, changes: {} },
  CARINA_MEMORY_EXTRACTION: {
    payload: { chatId: 'chat-a', carinaMessageId: 'line-a', answererId: 'character-a', connectionProfileId: 'profile-a' },
    changes: {
      chatId: chat, carinaMessageId: { to: 'line-b' }, answererId: { to: 'character-b' }, connectionProfileId: profile,
    },
  },
  ESTABLISHED_FACT_MEMORIES: {
    payload: { chatId: 'chat-a', messageId: 'line-a' },
    changes: { chatId: chat, messageId: { to: 'line-b' } },
  },
  DISGUISE_REVEAL_MEMORIES: {
    payload: { chatId: 'chat-a', wearerId: 'character-a', text: 'The Oboist was Percival in disguise.', learnerIds: ['character-b'] },
    changes: {
      chatId: chat, wearerId: { to: 'character-c' }, text: { to: 'The Usher was Percival in disguise.' }, learnerIds: { to: [] },
    },
  },
  CHARACTER_HEADSHOULDERS_BACKFILL: { payload: { characterId: 'character-a' }, changes: { characterId: { to: 'character-b' } } },
  REGENERATE_CONVERSATION_SUMMARIES: { payload: {}, changes: {} },
  HISTORY_SWEEP: {
    payload: { historyId: 'history-a' },
    changes: { historyId: { to: 'history-b' }, ignoreWait: { to: true }, continuation: { to: 1 } },
  },
};

type AnyPayload = Record<string, unknown>;
const TYPES = BackgroundJobTypeEnum.options;
const definition = (type: BackgroundJobType) => JOB_DEFINITIONS[type] as unknown as JobDefinition<AnyPayload>;
const sample = (type: BackgroundJobType) => SAMPLES[type] as unknown as {
  payload: AnyPayload;
  changes: Record<string, { to: unknown; on?: AnyPayload }>;
};
const merged = TYPES
  .map(type => [type, definition(type)] as const)
  .filter((entry): entry is readonly [BackgroundJobType, MergedJobDefinition<AnyPayload>] => isMergedJob(entry[1]));

/** Each field of each merging type: a waiting payload, and a request that differs from it in that field alone. */
const fieldCases = merged.flatMap(([type, def]) => Object.keys(def.fields).map(field => {
  const { payload, changes } = sample(type);
  const waiting = { ...payload, ...changes[field].on };
  return { type, field, def, rule: def.fields[field], waiting, incoming: { ...waiting, [field]: changes[field].to } };
}));

describe('what a definition says of a field is what its merge does', () => {
  it.each(fieldCases)('$type: $field', ({ def, field, rule, waiting, incoming }) => {
    const { merge } = def;
    expect(merge.key(incoming) !== merge.key(waiting)).toBe(rule === 'key');
    if (rule === 'key') return;

    const combined = merge.combine?.(incoming, waiting) ?? waiting;
    if (rule === 'replaced') {
      expect(combined[field]).not.toEqual(waiting[field]);
    } else {
      expect(combined[field]).toEqual(waiting[field]);
    }
  });

  it.each(merged)('%s: an identical request changes nothing', (type, def) => {
    const { payload } = sample(type);
    expect(def.merge.combine?.(payload, payload) ?? payload).toEqual(payload);
    expect(def.merge.combineOlder?.(payload, payload) ?? null).toBeNull();
  });

  it.each(merged)('%s: the field that narrows the read is in the key', (_type, def) => {
    if (def.merge.scope) expect(def.fields[def.merge.scope]).toBe('key');
  });

  // Without it, an older job that is retried after a newer one has run has the last word (L063, L075).
  it.each(merged)('%s: a newer job covers a failed one wherever the last asked for must be the last to run', (_type, def) => {
    expect(def.merge.coversFailed === true).toBe(def.serialKey !== null && def.maxAttempts > 1);
  });

  it.each(merged)('%s: jobs of one key are of one subject', (type, def) => {
    if (!def.serialKey) return;
    const { payload } = sample(type);
    for (const { field, incoming } of fieldCases.filter(c => c.type === type)) {
      if (def.fields[field] !== 'key') expect([field, def.serialKey(incoming)]).toEqual([field, def.serialKey({ ...payload, ...sample(type).changes[field].on })]);
    }
  });

  it('every reason says something', () => {
    const kept = fieldCases.flatMap(({ rule }) => (typeof rule === 'object' ? [rule.kept] : []));
    const never = TYPES.flatMap(type => {
      const { merge } = definition(type);
      return 'neverMerged' in merge ? [merge.neverMerged] : [];
    });
    expect(kept.length).toBeGreaterThan(0);
    expect(never.length).toBeGreaterThan(0);
    for (const reason of [...kept, ...never]) expect(reason.split(' ').length).toBeGreaterThan(5);
  });
});

describe('a definition is its own type\'s', () => {
  it.each(TYPES)('%s', type => {
    const def = definition(type);
    expect(def.payload).toBe(JOB_PAYLOAD_SCHEMAS[type]);
    expect(def.lane).toBe(JOB_TYPE_LANE[type]);
    expect(def.serialKey?.(sample(type).payload) ?? `${type}:`).toMatch(new RegExp(`^${type}:`));
  });

  it('a type this build does not know has none', () => {
    expect(definitionOf('A_RETIRED_TYPE')).toBeUndefined();
    expect(definitionOf('toString')).toBeUndefined();
    expect(definitionOf(undefined)).toBeUndefined();
  });

  it('only a room\'s turn keeps its main writes when a sibling database refuses its own', () => {
    expect(TYPES.filter(isMainPrimaryJobType)).toEqual(['AUTONOMOUS_ROOM_TURN']);
  });

  it('every type has a handler in the process that runs it, and none in the other', async () => {
    const { getHandler } = await import('@/lib/background-jobs/handlers/child-handlers');
    const { getServerHandler } = await import('@/lib/background-jobs/handlers/server-handlers');
    for (const type of TYPES) {
      const [here, elsewhere] = definition(type).runsIn === 'child' ? [getHandler, getServerHandler] : [getServerHandler, getHandler];
      expect(here(type)).toBeInstanceOf(Function);
      expect(() => elsewhere(type)).toThrow(`No handler registered for job type: ${type}`);
    }
  }, 120_000);

  it('a handler in the wrong registry does not compile', () => {
    const run: JobHandler = async () => undefined;
    // @ts-expect-error -- a type of the job child's has no place among the server's
    const misplaced: HandlersFor<'server'> = { TITLE_UPDATE: run };
    // @ts-expect-error -- and the child's registry is short of a type
    const short: HandlersFor<'child'> = { TITLE_UPDATE: run };
    expect([misplaced, short]).toHaveLength(2);
  });

  // A handler there cannot be killed. Without a key, the retry of a job that was
  // handed back would run beside the handler that did not stop.
  it('a type that runs in the server has a serial key', () => {
    expect(TYPES.filter(type => definition(type).runsIn === 'server' && definition(type).serialKey === null)).toEqual([]);
  });
});

describe('payload schemas', () => {
  it.each(fieldCases)('$type keeps $field as it was written', ({ type, waiting, incoming }) => {
    expect(JOB_PAYLOAD_SCHEMAS[type].parse(waiting)).toEqual(waiting);
    expect(JOB_PAYLOAD_SCHEMAS[type].parse(incoming)).toEqual(incoming);
  });

  it.each(TYPES)('%s takes a row with a key of another build', type => {
    expect(JOB_PAYLOAD_SCHEMAS[type].safeParse({ ...sample(type).payload, retentionDays: 30 }).success).toBe(true);
  });

  it.each(TYPES.filter(type => Object.keys(SAMPLES[type].changes).length > 0))('%s refuses an empty payload', type => {
    expect(JOB_PAYLOAD_SCHEMAS[type].safeParse({}).success).toBe(false);
  });

  it('a run\'s override of one consolidation knob brings no default for the others', () => {
    const settings = { consolidation: { clusterThreshold: 0.5 } };
    const parsed = JOB_PAYLOAD_SCHEMAS.MEMORY_MAINTENANCE.parse({ characterId: 'c', reason: 'manual', settings });
    expect(parsed.settings).toEqual(settings);
    expect(JOB_PAYLOAD_SCHEMAS.MEMORY_MAINTENANCE.safeParse({
      characterId: 'c', reason: 'manual', settings: { consolidation: { clusterThreshold: 2 } },
    }).success).toBe(false);
  });
});

describe('enqueue goes by the table', () => {
  let repos: FakeRepositories;
  const rowOf = (type: BackgroundJobType, id: string, payload: AnyPayload): BackgroundJob => ({
    id, type, status: 'PENDING', payload, priority: 400, attempts: 0, maxAttempts: 3,
    scheduledAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  });

  beforeEach(() => {
    repos = useFakeRepositories({
      backgroundJobs: {
        create: async row => ({ ...rowOf(row.type, 'fresh', row.payload), maxAttempts: row.maxAttempts }),
        createBatch: async rows => rows.map((_row, i) => `batch-${i}`),
        findAbsorbers: async () => [],
        updateQueuedPayload: async () => true,
        updateQueuedPriority: async () => true,
      },
      embeddingProfiles: { findById: async () => null },
    });
  });

  it.each(TYPES)('%s joins a waiting job of its key, or never one', async type => {
    const { payload } = sample(type);
    const jobs = repos.mocks.backgroundJobs;
    jobs.findAbsorbers.mockResolvedValue([rowOf(type, 'waiting', payload)]);
    const joins = isMergedJob(definition(type));

    expect(await enqueue(type, payload as never)).toEqual(joins ? { jobId: 'waiting', isNew: false } : { jobId: 'fresh', isNew: true });
    expect(jobs.findAbsorbers).toHaveBeenCalledTimes(joins ? 1 : 0);
    expect(jobs.create).toHaveBeenCalledTimes(joins ? 0 : 1);
  });

  it('a request written held is taken in by a held job alone', async () => {
    await enqueue('EMBEDDING_GENERATE', SAMPLES.EMBEDDING_GENERATE.payload, { held: true });
    expect(repos.mocks.backgroundJobs.findAbsorbers).toHaveBeenCalledWith('EMBEDDING_GENERATE', ['HELD'], expect.anything());
  });

  it.each(TYPES)('%s gets its type\'s attempts, unless the caller names a number', async type => {
    const jobs = repos.mocks.backgroundJobs;
    await enqueue(type, sample(type).payload as never);
    await enqueue(type, sample(type).payload as never, { maxAttempts: 4 });
    expect(jobs.create.mock.calls.map(([row]) => row.maxAttempts)).toEqual([definition(type).maxAttempts, 4]);
  });

  it('so do the rows of a batch, which are inserted without it', async () => {
    const jobs = repos.mocks.backgroundJobs;
    await enqueueEmbeddingGenerateMany([SAMPLES.EMBEDDING_GENERATE.payload]);
    await enqueueMemoryExtractionBatch('chat-a', 'profile-a', ['line-1']);
    const rows = jobs.createBatch.mock.calls.flatMap(([batch]) => batch);
    expect(rows.map(row => row.type)).toEqual(['EMBEDDING_GENERATE', 'MEMORY_EXTRACTION']);
    for (const row of rows) expect(row.maxAttempts).toBe(definition(row.type).maxAttempts);
  });
});

defineFence({
  name: 'a job queued past its definition',
  door: '`enqueue` or a named `enqueue…` function (lib/background-jobs/queue-service.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/background-jobs/queue-service.ts', 'lib/background-jobs/handlers/memory-extraction.ts'],
  find: /\b(?:enqueueJob|enqueueDeduped)\b/,
  allowed: { 'lib/background-jobs/queue-service.ts': 'the door itself: `enqueue` picks between the two by the definition' },
  catches: ["await enqueueJob('TITLE_UPDATE', payload)", "await enqueueDeduped('TITLE_UPDATE', payload, rule)"],
  passes: ["await enqueue('TITLE_UPDATE', payload)", 'await enqueueTitleUpdate(payload)'],
});
