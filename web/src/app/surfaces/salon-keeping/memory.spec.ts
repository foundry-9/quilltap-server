import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MaintenanceReport } from '@/lib/memory/maintenance/types';

import { clearBody, pressKey } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { button, buttons, dialog, mountAurora, type } from '../aurora/spec-harness';
import { MaintenanceDialog } from './maintenance-dialog';
import { MemoryList } from './memory-list';
import { words } from './testing';

const memory = (id: string, more: object = {}) => ({
  id,
  characterId: 'c1',
  summary: `Summary of ${id}`,
  content: `What happened with ${id}.`,
  keywords: ['tea'],
  tags: [],
  tagDetails: [],
  importance: 0.9,
  source: 'AUTO',
  tier: 'hot',
  keystone: false,
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-01T09:00:00.000Z',
  ...more,
});

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const listUrl = (more: Record<string, string> = {}) =>
  `GET /api/v1/memories?${new URLSearchParams({ characterId: 'c1', limit: '30', offset: '0', sortBy: 'createdAt', sortOrder: 'desc', ...more })}`;

describe('a character’s memories', () => {
  async function open(routes: Record<string, RouteAnswer>) {
    const bed = await mountAurora(MemoryList, { routes, inputs: { characterId: 'c1' } });
    await bed.until(() => expect(words(bed.element)).not.toContain('Loading memories'));
    const cards = () => [...bed.element.querySelectorAll('qt-memory-card')].map((card) => words(card.querySelector('.line-clamp-2')));
    const sent = (method: string) => bed.requests.filter((r) => r.method === method);
    return { ...bed, cards, sent };
  }

  it('shows each with what is known of it, and the digest that took an archived one’s place', async () => {
    const { element, until } = await open({
      [listUrl()]: {
        memories: [
          memory('a', { keystone: true, content: 'x'.repeat(200) }),
          memory('b', { tier: 'cold', supersededById: 'd', importance: 0.1 }),
          memory('d', { source: 'CONSOLIDATED', consolidatedFrom: ['b', 'c'], importance: 0.5 }),
        ],
        totalCount: 3,
      },
      'GET /api/v1/memories/d': { memory: memory('d', { source: 'CONSOLIDATED', consolidatedFrom: ['b', 'c'] }) },
    });
    const cards = [...element.querySelectorAll('qt-memory-card')].map(words);
    expect(cards[0]).toMatch(/High ?Keystone ?Auto/);
    expect(cards[1]).toMatch(/Low ?Archived ?Auto/);
    expect(cards[2]).toContain('Digested from 2 notes.');
    button('Show more', element).click();
    await until(() => button('Show less', element));
    button('Superseded by a newer memory').click();
    await until(() => expect(words(dialog())).toContain('Summary of d'));
    expect(buttons('Edit', dialog()!)).toEqual([]);
  });

  it('asks the server for what is searched, sorted and filtered, once typing pauses', async () => {
    const { element, cards, sent, until } = await open({
      [listUrl()]: { memories: [memory('a')], totalCount: 1 },
      [listUrl({ search: 'boat' })]: { memories: [memory('b')], totalCount: 1 },
      [listUrl({ sortOrder: 'asc', search: 'boat' })]: { memories: [], totalCount: 0 },
    });
    const box = element.querySelector<HTMLInputElement>('[aria-label="Search memories"]')!;
    type(box, 'bo');
    type(box, 'boat');
    await until(() => expect(cards()).toEqual(['Summary of b']));
    expect(sent('GET').filter((r) => r.url.includes('search='))).toHaveLength(1);
    button('↓').click();
    await until(() => expect(words(element)).toContain('No memories match your search'));
  });

  it('tears one out only once told to, and says so when it could not', async () => {
    let refuse = true;
    let gone = false;
    const { cards, sent, toasts, until } = await open({
      [listUrl()]: () => ({ memories: gone ? [] : [memory('a')], totalCount: gone ? 0 : 1 }),
      'DELETE /api/v1/memories/a': () => {
        if (refuse) return jsonResponse({ error: 'The page is stuck.' }, 500);
        gone = true;
        return { success: true };
      },
    });
    const remove = async () => {
      button('Delete').click();
      await until(() => expect(words(dialog())).toContain('Tear this page from the Commonplace Book?'));
      button('Delete memory', dialog()!).click();
    };
    await remove();
    await until(() => expect(toasts()).toContain('The page is stuck.'));
    expect(cards()).toHaveLength(1);
    refuse = false;
    await until(() => expect(dialog()).toBeNull());
    await remove();
    await until(() => expect(cards()).toEqual([]));
    expect(sent('DELETE')).toHaveLength(2);
  });

  it('corrects one, and says what of it did not take', async () => {
    const { sent, toasts, until } = await open({
      [listUrl()]: { memories: [memory('a')], totalCount: 1 },
      'PUT /api/v1/memories/a': { memory: memory('a'), warning: 'There are five keystones already.' },
    });
    button('Edit').click();
    await until(() => expect(words(dialog())).toContain('Edit Memory'));
    type(document.querySelector('#memory-summary')!, 'The regatta');
    type(document.querySelector('#memory-keywords')!, 'boats, , oars ');
    await until(() => button('Save Changes').click());
    await until(() => expect(dialog()).toBeNull());
    expect(sent('PUT')[0].body).toEqual({
      characterId: 'c1',
      summary: 'The regatta',
      keywords: ['boats', 'oars'],
      loaded: { summary: 'Summary of a', keywords: ['tea'] },
    });
    expect(toasts()).toEqual(expect.arrayContaining(['Memory updated', 'There are five keystones already.']));
  });

  /** Open the editor on one memory. */
  async function correcting(stored: ReturnType<typeof memory>, put: RouteAnswer = { memory: stored }) {
    const bed = await open({ [listUrl()]: { memories: [stored], totalCount: 1 }, 'PUT /api/v1/memories/a': put });
    button('Edit').click();
    await bed.until(() => expect(words(dialog())).toContain('Edit Memory'));
    return { ...bed, save: () => bed.until(() => button('Save Changes').click()) };
  }

  it('sends only the importance when only that was changed (#1095)', async () => {
    const { sent, save, until } = await correcting(memory('a'));
    type(document.querySelector('#memory-importance')!, '0.3');
    await save();
    await until(() => expect(dialog()).toBeNull());
    expect(sent('PUT').map((r) => r.body)).toEqual([{ characterId: 'c1', importance: 0.3, loaded: { importance: 0.9 } }]);
  });

  it('sends only the content when only that was changed (#1095)', async () => {
    const { sent, save, until } = await correcting(memory('a'));
    button('Edit markdown source', dialog()!).click();
    await until(() => type(dialog()!.querySelector('textarea')!, 'The boat sank.'));
    await save();
    await until(() => expect(dialog()).toBeNull());
    expect(sent('PUT').map((r) => r.body)).toEqual([
      { characterId: 'c1', content: 'The boat sank.', loaded: { content: 'What happened with a.' } },
    ]);
  });

  it('sends nothing for a form left as it was, however its keywords are spaced (#1095)', async () => {
    const { sent, toasts, save, until } = await correcting(memory('a', { keywords: ['tea, green ', ' cake', 'automatic episode'] }));
    type(document.querySelector('#memory-keywords')!, 'tea,green,cake,');
    await save();
    await until(() => expect(dialog()).toBeNull());
    expect(sent('PUT')).toEqual([]);
    expect(toasts()).toEqual([]);
  });

  it('keeps what was typed when the same field was changed elsewhere, and reads the list again (#1095)', async () => {
    const { sent, save, until } = await correcting(memory('a'), () => jsonResponse({ error: 'Another hand has been at it.' }, 409));
    const reads = sent('GET').length;
    type(document.querySelector('#memory-summary')!, 'The regatta');
    await save();
    await until(() => expect(words(dialog())).toContain('Another hand has been at it.'));
    expect(document.querySelector<HTMLInputElement>('#memory-summary')!.value).toBe('The regatta');
    await until(() => expect(sent('GET').length).toBeGreaterThan(reads));
    expect(document.querySelector<HTMLInputElement>('#memory-summary')!.value).toBe('The regatta');
  });

  it('sends every field of a new one (#1095)', async () => {
    const { sent, until } = await open({
      [listUrl()]: { memories: [], totalCount: 0 },
      'POST /api/v1/memories': () => jsonResponse({ memory: memory('n') }, 201),
    });
    button('Add Memory').click();
    await until(() => expect(words(dialog())).toContain('Add Memory'));
    type(document.querySelector('#memory-summary')!, 'The regatta');
    await until(() => button('Create Memory').click());
    await until(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0].body).toEqual({ characterId: 'c1', summary: 'The regatta', content: '', importance: 0.5, keystone: false, keywords: [] });
  });

  it('leaves the markers Quilltap set out of the keywords box (#1021)', async () => {
    const marked = memory('a', { keywords: ['tea', 'from a stretch', 'automatic episode'] });
    const { until } = await open({ [listUrl()]: { memories: [marked], totalCount: 1 } });
    button('Edit').click();
    await until(() => expect(words(dialog())).toContain('Edit Memory'));
    expect(document.querySelector<HTMLInputElement>('#memory-keywords')!.value).toBe('tea');
  });

  it('asks before Escape drops one half written, where React loses it', async () => {
    const { until } = await open({ [listUrl()]: { memories: [], totalCount: 0 } });
    button('Add Memory').click();
    await until(() => expect(words(dialog())).toContain('Add Memory'));
    const summary = document.querySelector<HTMLInputElement>('#memory-summary')!;
    type(summary, 'The regatta');
    await until(() => pressKey('Escape', summary));
    await until(() => expect(document.querySelectorAll('[data-qt-modal]')).toHaveLength(2));
    expect(summary.isConnected && summary.value).toBe('The regatta');
  });

  it('reads the list again when told the memories were rewritten', async () => {
    let title = 'a';
    const { fixture, cards, until } = await open({ [listUrl()]: () => ({ memories: [memory(title)], totalCount: 1 }) });
    title = 'b';
    fixture.componentRef.setInput('refreshKey', 1);
    await until(() => expect(cards()).toEqual(['Summary of b']));
  });
});

describe('memory maintenance', () => {
  const MAINTAIN = 'POST /api/v1/memories?action=maintain';
  const report: MaintenanceReport = {
    characterId: 'c1',
    characterName: 'Lucasta',
    reason: 'manual',
    dryRun: true,
    startedAt: '',
    finishedAt: '',
    durationMs: 10,
    phases: [
      { phase: 'fold-near-duplicates', status: 'ran', durationMs: 1200 },
      { phase: 'retire', status: 'skipped', skippedBecause: 'no-retention-window', durationMs: 0 },
    ],
    fold: { eligible: 40, groups: [], folded: 3, deferred: 2, groupsDeferred: 0, groupsFailed: 0 },
    demote: { cap: 1500, hotTotal: 1700, demotable: 1600, protected: 100, excess: 100, demoted: 100, demotedIds: [], highestScoreDemoted: null },
    consolidation: {
      characterId: 'c1',
      stats: { candidates: 9, clustersQualified: 1, clustersAttempted: 1, digestsCreated: 0, digestsUpdated: 0, clustersDeferred: 0, immatureSkipped: 4, noEmbeddingSkipped: 0, budgetExhausted: false, durationMs: 100 },
      clusters: [
        {
          bucket: { kind: 'other', subjectName: 'Orlando' },
          clusterKind: 'episodic',
          status: 'proposed',
          memberIds: ['m1', 'm2'],
          memberContents: ['He rowed.', 'He sank.'],
          keepStandalone: ['m2'],
          digests: [{ id: 'd', action: 'create', content: 'He rowed, and sank.', kind: 'episodic', importance: 0.6, memberIds: ['m1'] }],
          contradictions: [{ olderId: 'm1-older-id', newerId: 'm2-newer-id', note: '' }],
        },
      ],
    },
  } as unknown as MaintenanceReport;
  const counts = { 'GET /api/v1/memories?action=character-memory-counts': { characters: [{ id: 'c1', name: 'Lucasta', demotable: 1600 }] } };
  const tick = (label: string) => [...dialog()!.querySelectorAll('label')].find((one) => words(one).startsWith(label))!.querySelector('input')!.click();

  it('rehearses, shows what each phase would do, and forgets it once another run is described', async () => {
    const bed = await mountAurora(MaintenanceDialog, { routes: { [MAINTAIN]: { report } }, inputs: { characterId: 'c1' } });
    button('Dry run').click();
    await bed.until(() => expect(words(dialog())).toContain('rehearsed · 1.2s'));
    expect(bed.requests.find((r) => r.method === 'POST')?.body).toEqual({ characterId: 'c1', phases: ['fold-near-duplicates', 'consolidate', 'demote', 'retire'], dryRun: true });
    const said = words(dialog());
    for (const line of ['skipped — no archive retention window is set', '3Would fold', '2 notes wait for a later comparison.', '100 counted notes over the cap', 'About Orlando', '• He sank. (kept on the shelf as it is)', 'new digest · episodic · importance 60% · from 1 note', 'm1-older superseded by m2-newer', '4 notes are too young to fold.']) {
      expect(said).toContain(line);
    }
    tick('Retire');
    await bed.until(() => expect(words(dialog())).toContain('Choose the phases'));
  });

  it('rehearses consolidation for one character only, and holds a cap to its bounds', async () => {
    const bed = await mountAurora(MaintenanceDialog, { routes: { ...counts, [MAINTAIN]: { reports: [report] } } });
    const whose = document.querySelector<HTMLSelectElement>('#maintenance-target')!;
    await bed.until(() => expect(words(whose)).toContain('Lucasta (1,600 counted)'));
    expect(button('Run for real').disabled).toBe(true);
    whose.value = '__all__';
    whose.dispatchEvent(new Event('change'));
    await bed.until(() => expect(button('Run for real').disabled).toBe(false));
    expect(button('Dry run').disabled).toBe(true);
    tick('Consolidate');
    await bed.until(() => expect(button('Dry run').disabled).toBe(false));
    type(document.querySelector('#maintenance-cap')!, '1');
    await bed.until(() => expect(button('Dry run').disabled).toBe(true));
    type(document.querySelector('#maintenance-cap')!, '2000');
    await bed.until(() => button('Dry run').click());
    await bed.until(() => expect(words(dialog()!.querySelector('tbody'))).toBe('Lucasta3 1,600 / 1,500 100—'));
    expect(bed.requests.find((r) => r.method === 'POST')?.body).toMatchObject({ settings: { cap: 2000 } });
  });

  it('queues the real run and shuts, or says why it could not', async () => {
    let refuse = true;
    const bed = await mountAurora(MaintenanceDialog, {
      routes: { [MAINTAIN]: () => (refuse ? jsonResponse({ error: 'The staff are abed.' }, 503) : { jobIds: ['j'] }) },
      inputs: { characterId: 'c1' },
    });
    const closed = vi.fn();
    bed.fixture.componentInstance.closed.subscribe(closed);
    button('Run for real').click();
    await bed.until(() => expect(words(dialog())).toContain('The staff are abed.'));
    expect(closed).not.toHaveBeenCalled();
    refuse = false;
    button('Run for real').click();
    await bed.until(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(bed.toasts()).toContain('The staff have been sent round; the work proceeds below stairs.');
  });
});
