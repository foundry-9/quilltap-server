import { TestBed } from '@angular/core/testing';

import { WorkspaceService } from '../workspace.service';
import { OPEN_TASKS_QUEUE_LABEL, injectOpenTasksQueueAction } from './open-tasks-queue-action';

describe('injectOpenTasksQueueAction', () => {
  const openTab = vi.fn();

  beforeEach(() => {
    openTab.mockReset();
    TestBed.configureTestingModule({ providers: [{ provide: WorkspaceService, useValue: { openTab } }] });
  });

  afterEach(() => TestBed.resetTestingModule());

  const actionFor = (type: Parameters<typeof injectOpenTasksQueueAction>[0]) =>
    TestBed.runInInjectionContext(() => injectOpenTasksQueueAction(type));

  it('is labelled Open Tasks Queue and opens nothing until pressed', () => {
    const action = actionFor('MEMORY_EXTRACTION');
    expect(OPEN_TASKS_QUEUE_LABEL).toBe('Open Tasks Queue');
    expect(action.label).toBe('Open Tasks Queue');
    expect(openTab).not.toHaveBeenCalled();
  });

  it("opens the Settings tab at the Tasks Queue card, filtered to the job type's kind", () => {
    actionFor('MEMORY_EXTRACTION').onClick();
    expect(openTab).toHaveBeenCalledTimes(1);
    const [kind, payload] = openTab.mock.calls[0] as [string, Record<string, unknown>];
    expect(kind).toBe('settings');
    expect(payload).toMatchObject({ section: 'tasks-queue', kind: 'memory' });

    actionFor('STORY_BACKGROUND_GENERATION').onClick();
    expect(openTab.mock.calls[1]?.[1]).toMatchObject({ section: 'tasks-queue', kind: 'image' });
  });

  it('opens the card unfiltered for a job type no chip counts', () => {
    actionFor('LLM_LOG_CLEANUP').onClick();
    const [kind, payload] = openTab.mock.calls[0] as [string, Record<string, unknown>];
    expect(kind).toBe('settings');
    expect(payload).toMatchObject({ section: 'tasks-queue' });
    expect(payload['kind']).toBeUndefined();
  });
});
