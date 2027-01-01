/**
 * The jobs that form, rebuild and look after memories.
 *
 * @module lib/background-jobs/definitions/memory
 */

import { JOB_PAYLOAD_SCHEMAS, type JobPayloads } from '@/lib/schemas/job-payloads';
import { MAINTENANCE_PHASES, type MaintenancePhase } from '@/lib/schemas/maintenance-phases';
import { isOpenEndedTurnExtraction, JOB_TYPE_LANE, memoryExtractionPassOf } from '../job-lanes';
import { latestProfile, type MergedJobDefinition, type UnmergedJobDefinition } from './types';

type ExtractionPayload = JobPayloads['MEMORY_EXTRACTION'];
type MaintenancePayload = JobPayloads['MEMORY_MAINTENANCE'];

/** What makes two memory extraction jobs the same work. */
export function memoryExtractionKey(p: ExtractionPayload): string {
  return JSON.stringify([
    p.chatId,
    p.turnOpenerMessageId ?? null,
    p.extractionAnchorMessageId ?? null,
    memoryExtractionPassOf(p),
    p.cursor ?? null,
    p.sceneCloseId ?? null,
    // A ranged episode job and each continuation of it are their own work.
    p.episodeRange ? [p.episodeRange.afterMessageId, p.episodeRange.throughMessageId] : null,
  ]);
}

/**
 * A waiting fold catch-up with the flags of a request for the same stretch that
 * it lacks, or null when it lacks none. `ignoreIdle` and `backfill` say that
 * the reading is wanted whatever the chat is doing and outside the hourly
 * limit. Each continuation passes them on, so a waiting job that did not gain
 * them would leave the rest of the backlog unread. It never loses one, and
 * only a fold gains one: a turn asked for live is counted against the limit
 * although a rebuild asks for it too.
 */
function withFoldFlags(incoming: ExtractionPayload, waiting: ExtractionPayload): ExtractionPayload | null {
  const pass = memoryExtractionPassOf(waiting);
  if (pass !== 'other-fold' && pass !== 'episode-fold') return null;
  const ignoresIdle = (p: ExtractionPayload) => p.ignoreIdle === true || p.foldOtherIgnoreIdle === true;
  const gained = {
    ...(ignoresIdle(incoming) && !ignoresIdle(waiting) ? { ignoreIdle: true } : {}),
    ...(incoming.backfill === true && waiting.backfill !== true ? { backfill: true } : {}),
  };
  return Object.keys(gained).length > 0 ? { ...waiting, ...gained } : null;
}

/** What a waiting extraction job is to run when a newer request joins it; null when it gains nothing. */
export function combineExtractions(incoming: ExtractionPayload, waiting: ExtractionPayload): ExtractionPayload | null {
  if (incoming.reread) {
    if (!waiting.reread) return incoming;
    // Two re-rolls of one line name two replaced variants, and a running job
    // may still write memories stamped with either. Only two rereads from
    // given lines on stay one: a whole reading covers them.
    const { fromLinesOn, ...reread } = incoming.reread;
    return {
      ...incoming,
      reread: {
        ...reread,
        messageIds: Array.from(new Set([...waiting.reread.messageIds, ...incoming.reread.messageIds])),
        ...(fromLinesOn && waiting.reread.fromLinesOn ? { fromLinesOn } : {}),
      },
    };
  }
  const flagged = withFoldFlags(incoming, waiting);
  if (!flagged && incoming.connectionProfileId === waiting.connectionProfileId) return null;
  return { ...(flagged ?? waiting), connectionProfileId: incoming.connectionProfileId };
}

/**
 * The first response of a turn creates the job; the later responses of a
 * multi-character turn join it while it waits. Greeting and continue turns
 * (no opener and no anchor) are one job for the tail and not one for each
 * assistant message. Autonomous chats name an anchor per speaker, so that
 * successive triggers are jobs of their own.
 *
 * A live turn absorbs `'pending'`: a running job may have read the transcript
 * before the newest line was spoken, so that line needs a follow-up (#956).
 * The follow-up waits for the running job (`turnExtractionWaitUntil`) and then
 * reads only the lines past the chat's `turn` cursor, or past what the earlier
 * job noted (`turnReadThrough`) when a later turn has moved the cursor on, so
 * nothing is counted twice.
 *
 * A reread (an edited line, a swipe re-roll) absorbs `'pending'` too, since a
 * running job may have read the old text (#1009). It takes the place of the
 * waiting job's payload: a whole read covers the lines that job was for. One that
 * reads only from given lines on does not, so it never joins a live job, and no
 * live job or backfill joins it: it may read nothing at all, and the line that
 * the other was for would never be read. Beside
 * a running job it gets a job of its own, which waits for that one and retires
 * what it wrote. A running reread that queues its own follow-up passes
 * `skipDedupCheck`: in the job child a replacement that misses goes unseen.
 *
 * Everything else absorbs `'active'`: an anchored turn, a backfill, a fold and
 * a scene close cover a fixed stretch, and a second job for the same key would
 * extract it again and count its memories twice (admission is keyed per job
 * attempt, not per turn).
 *
 * Any other request gives a waiting job its connection profile, since the
 * latest one wins, and a fold catch-up the flags it lacks, and nothing else: a
 * reread stays a reread, a rebuild a rebuild, and a turn whose opener was
 * deleted keeps the note of where its lines went. A job that queues its own
 * follow-up passes `keepWaitingPayload`: the profile it was made with is no
 * newer than the waiting job's, so only the flags are taken from it.
 *
 * Jobs of one turn are kept apart by the handler (`turnExtractionWaitUntil`),
 * not by a serial key.
 */
export const MEMORY_EXTRACTION: MergedJobDefinition<ExtractionPayload> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.MEMORY_EXTRACTION,
  lane: JOB_TYPE_LANE.MEMORY_EXTRACTION,
  maxAttempts: 3,
  merge: {
    key: memoryExtractionKey,
    scope: 'chatId',
    absorbs: p => (isOpenEndedTurnExtraction(p) || p.reread ? 'pending' : 'active'),
    mayJoin: (incoming, queued) =>
      incoming.reread ? !incoming.reread.fromLinesOn || !!queued.reread : !queued.reread?.fromLinesOn,
    combine: combineExtractions,
    combineOlder: withFoldFlags,
  },
  serialKey: null,
  fields: {
    chatId: 'key',
    turnOpenerMessageId: 'key',
    extractionAnchorMessageId: 'key',
    extractAfterMessageId: { kept: 'It follows from the anchor, which is in the key: the anchor of the speaker before.' },
    readThroughMessageIds: 'note',
    putOff: 'note',
    joinedTurn: 'note',
    readThroughMessageId: 'note',
    connectionProfileId: 'replaced',
    pass: 'key',
    cursor: 'key',
    ignoreIdle: 'replaced',
    sceneCloseId: 'key',
    episodeRange: 'key',
    // Taken by a fold catch-up, and with the rest of a reread. A waiting turn keeps its own.
    backfill: 'replaced',
    reread: 'replaced',
    foldOtherCatchup: 'key',
    foldOtherIgnoreIdle: { kept: 'Only rows of an older build have it. `ignoreIdle` is what a request sets, and is gained.' },
    foldEpisodeCatchup: 'key',
  },
};

/**
 * Each Carina answer is a distinct message, so this only guards against an
 * accidental double-enqueue for the same message (e.g. a retry of
 * `runCarinaQuery`). The message does not change, so a running job covers it. A
 * waiting one takes the latest request's connection profile.
 */
export const CARINA_MEMORY_EXTRACTION: MergedJobDefinition<JobPayloads['CARINA_MEMORY_EXTRACTION']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.CARINA_MEMORY_EXTRACTION,
  lane: JOB_TYPE_LANE.CARINA_MEMORY_EXTRACTION,
  maxAttempts: 3,
  merge: { key: p => `${p.chatId}:${p.carinaMessageId}`, scope: 'chatId', absorbs: 'active', combine: latestProfile },
  serialKey: null,
  fields: {
    chatId: 'key',
    carinaMessageId: 'key',
    answererId: { kept: 'An answer has one answerer, so two requests for it name the same character.' },
    connectionProfileId: 'replaced',
  },
};

/** Runs once per post, whose text does not change, so a running job covers it. */
export const ESTABLISHED_FACT_MEMORIES: MergedJobDefinition<JobPayloads['ESTABLISHED_FACT_MEMORIES']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.ESTABLISHED_FACT_MEMORIES,
  lane: JOB_TYPE_LANE.ESTABLISHED_FACT_MEMORIES,
  maxAttempts: 3,
  merge: { key: p => `${p.chatId}:${p.messageId}`, scope: 'chatId', absorbs: 'active' },
  serialKey: null,
  fields: { chatId: 'key', messageId: 'key' },
};

export const DISGUISE_REVEAL_MEMORIES: UnmergedJobDefinition<JobPayloads['DISGUISE_REVEAL_MEMORIES']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.DISGUISE_REVEAL_MEMORIES,
  lane: JOB_TYPE_LANE.DISGUISE_REVEAL_MEMORIES,
  maxAttempts: 3,
  merge: {
    neverMerged: 'Each request is a change of face of its own, so a second one for the same words is a second '
      + 'observation, and may name other learners.',
  },
  serialKey: null,
};

/**
 * The phases a request asks for by hand: they run whatever the enabled
 * switches and per-phase toggles say. A manual request exempts what it names
 * (every phase when it names none); an automatic one exempts nothing.
 */
export function exemptPhasesOf(payload: MaintenancePayload): MaintenancePhase[] {
  if (payload.exemptPhases) return payload.exemptPhases;
  if (payload.reason !== 'manual') return [];
  return payload.phases ?? [...MAINTENANCE_PHASES];
}

/** Union two phase lists; `undefined` (every phase) absorbs anything. */
function unionPhases(a: MaintenancePhase[] | undefined, b: MaintenancePhase[] | undefined): MaintenancePhase[] | undefined {
  if (!a || !b) return undefined;
  return Array.from(new Set([...a, ...b]));
}

/** A waiting job's payload with the request folded in. Each phase keeps its own exemption. */
function widenMaintenance(incoming: MaintenancePayload, waiting: MaintenancePayload): MaintenancePayload {
  const phases = unionPhases(waiting.phases, incoming.phases);
  const exemptPhases = Array.from(new Set([...exemptPhasesOf(waiting), ...exemptPhasesOf(incoming)]));
  const widened: MaintenancePayload = {
    ...waiting,
    ...(phases ? { phases } : {}),
    // For the ledger and the logs only: what may skip the switches is `exemptPhases`.
    reason: incoming.reason === 'manual' ? 'manual' : waiting.reason,
    exemptPhases,
    ...(incoming.settings ? { settings: { ...waiting.settings, ...incoming.settings } } : {}),
  };
  if (!phases) delete widened.phases;
  return widened;
}

/**
 * Keyed on the character, whatever the reason (bug 221): a waiting job widens
 * to the phases asked for and adopts the requested overrides, so the daily
 * sweep, a watermark run and a manual run collapse into one job. Each phase
 * keeps its own exemption (`exemptPhases`): a manual request's phases run
 * whatever the switches say, an automatic request's never do, so merging
 * the two never lends a scheduled phase the manual exemption.
 *
 * A running job never takes a request in: it has already read the corpus and
 * may be past the phase asked for. The request gets a job of its own, which is
 * not claimed until the running one has finished (`serialKey`), so two runs
 * never work on one character at once.
 *
 * One attempt: a rerun redoes every model call, and the next scheduled or
 * watermark pass picks up whatever this one left.
 */
export const MEMORY_MAINTENANCE: MergedJobDefinition<MaintenancePayload> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.MEMORY_MAINTENANCE,
  lane: JOB_TYPE_LANE.MEMORY_MAINTENANCE,
  maxAttempts: 1,
  merge: { key: p => p.characterId, scope: 'characterId', absorbs: 'pending', combine: widenMaintenance },
  serialKey: p => `MEMORY_MAINTENANCE:${p.characterId}`,
  fields: { characterId: 'key', phases: 'replaced', reason: 'replaced', exemptPhases: 'replaced', settings: 'replaced' },
  hooks: { afterCommit: ['invalidate-frozen-archive', 'record-maintenance-outcome'] },
};

/**
 * A running regeneration is already wiping and re-queuing the chat, and a
 * second would wipe what the first just re-extracted, so a running job covers
 * the request. A waiting one takes the latest request's connection profile.
 *
 * It takes nothing from the regenerate-all fan-out, which passes
 * `keepWaitingPayload`. `startRegenerateAll`
 * (`lib/background-jobs/regenerate-all-sweep.ts`) deletes every unfinished
 * MEMORY_REGENERATE_CHAT job before it queues the fan-out. So a waiting job
 * that the fan-out meets was asked for after the sweep began, and its profile
 * is newer than the ones the sweep was started with.
 *
 * One attempt: a retry would double-enqueue the per-turn extraction jobs
 * spawned by the first.
 */
export const MEMORY_REGENERATE_CHAT: MergedJobDefinition<JobPayloads['MEMORY_REGENERATE_CHAT']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.MEMORY_REGENERATE_CHAT,
  lane: JOB_TYPE_LANE.MEMORY_REGENERATE_CHAT,
  maxAttempts: 1,
  merge: { key: p => p.chatId, scope: 'chatId', absorbs: 'active', combine: latestProfile },
  serialKey: null,
  fields: { chatId: 'key', connectionProfileId: 'replaced' },
};

/** What `startRegenerateAll` makes sure of, for both profiles of the fan-out. */
const NO_EARLIER_FAN_OUT = '`startRegenerateAll`, the one caller, deletes an unfinished fan-out before it queues '
  + 'its own, so only a second press of the same moment is ever merged.';

/**
 * One at a time: a running fan-out is already enqueuing every chat. One
 * attempt: a retry would re-enqueue every per-chat wipe.
 */
export const MEMORY_REGENERATE_ALL: MergedJobDefinition<JobPayloads['MEMORY_REGENERATE_ALL']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.MEMORY_REGENERATE_ALL,
  lane: JOB_TYPE_LANE.MEMORY_REGENERATE_ALL,
  maxAttempts: 1,
  merge: { key: () => 'all', absorbs: 'active' },
  serialKey: null,
  fields: { standardProfileId: { kept: NO_EARLIER_FAN_OUT }, dangerousProfileId: { kept: NO_EARLIER_FAN_OUT } },
};
