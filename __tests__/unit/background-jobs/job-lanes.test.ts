/**
 * @jest-environment node
 *
 * The lane table (jobs 4.15): every job type has a lane, the two payload
 * rules read what they should, and no older build's priority reads as a lane.
 */

import {
  JOB_LANES,
  JOB_TYPE_LANE,
  LANE_DISPLAY,
  LANE_PRIORITY,
  laneDisplayForPriority,
  laneForJob,
  laneForPriority,
  laneOfJob,
  priorityForLane,
} from '@/lib/background-jobs/job-lanes';
import { BackgroundJobTypeEnum } from '@/lib/schemas/job.types';

describe('the lane table', () => {
  it.each(BackgroundJobTypeEnum.options)('%s resolves to a lane, with or without a payload', (type) => {
    expect(JOB_LANES).toContain(laneForJob(type, {}));
    expect(JOB_LANES).toContain(laneForJob(type, null));
  });

  it('ranks no type the enum does not have', () => {
    expect(Object.keys(JOB_TYPE_LANE).sort()).toEqual([...BackgroundJobTypeEnum.options].sort());
  });

  it('gives the lanes distinct priorities, descending in claim order', () => {
    const priorities = JOB_LANES.map(priorityForLane);
    expect(new Set(priorities).size).toBe(JOB_LANES.length);
    expect(priorities).toEqual([...priorities].sort((a, b) => b - a));
    expect(priorities).toEqual([400, 300, 200, 100]);
  });

  it('puts what the operator sees ahead of memory work, and rebuilds last', () => {
    expect(laneForJob('TITLE_UPDATE', {})).toBe('foreground');
    expect(laneForJob('STORY_BACKGROUND_GENERATION', {})).toBe('foreground');
    expect(laneForJob('AUTONOMOUS_ROOM_SCHEDULE_TICK', {})).toBe('foreground');
    expect(laneForJob('CONVERSATION_RENDER', {})).toBe('indexing');
    expect(laneForJob('EMBEDDING_REINDEX_ALL', {})).toBe('indexing');
    expect(laneForJob('AUTONOMOUS_ROOM_TURN', {})).toBe('conversation');
    expect(laneForJob('MEMORY_REGENERATE_CHAT', {})).toBe('backfill');
    expect(laneForJob('MEMORY_MAINTENANCE', { reason: 'manual' })).toBe('backfill');
  });
});

describe('MEMORY_EXTRACTION', () => {
  it.each([
    ['a live turn with no pass', {}, 'conversation'],
    ["a live turn with pass 'turn'", { pass: 'turn' }, 'conversation'],
    ['a rebuild of history', { backfill: true }, 'backfill'],
    ['a rebuild of history at the turn grain', { pass: 'turn', backfill: true }, 'backfill'],
    ['an other-fold catch-up', { pass: 'other-fold' }, 'backfill'],
    ['an episode-fold catch-up', { pass: 'episode-fold' }, 'backfill'],
    ['a pre-Phase-D other-fold row', { foldOtherCatchup: true }, 'backfill'],
    ['a pre-Phase-D episode-fold row', { foldEpisodeCatchup: true }, 'backfill'],
  ] as const)('%s → %s', (_label, payload, lane) => {
    expect(laneForJob('MEMORY_EXTRACTION', payload)).toBe(lane);
  });
});

describe('EMBEDDING_GENERATE', () => {
  it.each([
    ['CONVERSATION_CHUNK', 'indexing'],
    ['MOUNT_CHUNK', 'indexing'],
    ['HELP_DOC', 'indexing'],
    ['MEMORY', 'backfill'],
    [undefined, 'backfill'],
  ] as const)('entityType %s → %s', (entityType, lane) => {
    expect(laneForJob('EMBEDDING_GENERATE', entityType ? { entityType } : {})).toBe(lane);
  });
});

describe('priorities and lanes', () => {
  it('round-trips every lane', () => {
    for (const lane of JOB_LANES) {
      expect(laneForPriority(LANE_PRIORITY[lane])).toBe(lane);
      expect(laneOfJob({ priority: LANE_PRIORITY[lane] })).toBe(lane);
    }
  });

  it.each([10, 0, -1, -2])("an older build's %d is not a lane", (priority) => {
    expect(laneForPriority(priority)).toBeNull();
    expect(laneOfJob({ priority })).toBeUndefined();
    expect(laneDisplayForPriority(priority)).toBeUndefined();
  });

  it('labels every lane once, in claim order', () => {
    expect(LANE_DISPLAY.map(entry => entry.lane)).toEqual([...JOB_LANES]);
    expect(laneDisplayForPriority(400)?.label).toBe('Front of House');
  });
});
