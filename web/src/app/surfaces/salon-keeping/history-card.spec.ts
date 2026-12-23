import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HistoryView } from '@/lib/history/view-types';

import { clearBody } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { WorkspaceService } from '../../workspace/workspace.service';
import { button, dialog, mountAurora, type } from '../aurora/spec-harness';
import { HistoryCard } from './history-card';
import { words } from './testing';

const URL = '/api/v1/projects/p-1?action=history';
const FILING = `POST ${URL}-filing`;
const view = (more: object = {}, history: object | null = {}): HistoryView =>
  ({
    history: history && { id: 'h', sweepEnabled: true, sweepFrom: '2026-11-01T00:00:00.000Z', lastSweptAt: null, sourceProjectIds: [], ...history },
    storeName: 'Harbour Lights',
    storeRefusal: null,
    sweepInFlight: false,
    filings: [],
    standingWords: 3,
    standingCapWords: 400,
    standingText: 'The mill stands.',
    ...more,
  }) as unknown as HistoryView;
const proposal = (proposedText: string) => ({ id: 'f-1', kind: 'standing-proposal', status: 'pending', proposedText, facts: ['The mill burned'], leads: [], itemCount: 1 });
const entry = (id: string, more: object = {}) => ({
  id,
  kind: 'entry',
  status: 'pending',
  path: `Knowledge/History/${id}.md`,
  mountPointId: 'mp',
  itemCount: 2,
  leads: ['The regatta'],
  origin: 'close',
  documentPresent: true,
  ...more,
});

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(routes: Record<string, RouteAnswer>, inputs: object = {}) {
  const openTab = vi.fn();
  const bed = await mountAurora(HistoryCard, {
    routes,
    inputs: { ownerKind: 'project', ownerId: 'p-1', ownerName: 'Harbour Lights', expanded: true, ...inputs },
    providers: [{ provide: WorkspaceService, useValue: { openTab } }],
  });
  await bed.until(() => expect(words(bed.element)).not.toContain('Leafing through the ledgers'));
  const sent = () => bed.requests.filter((r) => r.method !== 'GET').map((r) => ({ to: r.url, body: r.body }));
  return { ...bed, openTab, sent };
}
const standing = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>('[aria-label="Proposed standing facts"]')!;

describe('a running history', () => {
  it('is begun from its card', async () => {
    const { element, sent, until } = await open({ [`GET ${URL}`]: view({}, null), [`PUT ${URL}`]: view() });
    expect(words(element)).toContain('Harbour Lights keeps no history as yet.');
    button('Keep a history').click();
    await until(() => expect(sent()).toEqual([{ to: URL, body: { start: true, sweepEnabled: true } }]));
  });

  it('shows the sweep as saved, not as ticked, and moves its start only when asked', async () => {
    const { element, sent, until, toasts } = await open({ [`GET ${URL}`]: view(), [`PUT ${URL}`]: () => jsonResponse({ error: 'The clerk is away.' }, 503) });
    const daily = element.querySelector<HTMLInputElement>('.qt-checkbox')!;
    daily.click();
    expect(daily.checked).toBe(true);
    await until(() => expect(toasts()).toContain('The clerk is away.'));
    expect(button('Sweep from this date').disabled).toBe(true);
    type(element.querySelector<HTMLInputElement>('input[type="date"]')!, '2026-10-01');
    await until(() => button('Sweep from this date').click());
    await until(() => expect(sent().map((r) => r.body)).toEqual([{ sweepEnabled: false }, { sweepFrom: '2026-10-01' }]));
  });

  it('says what a sweep asked for came to', async () => {
    let answer: object = { queued: true };
    const { until, toasts } = await open({ [`GET ${URL}`]: view(), [`POST ${URL}-sweep`]: () => answer });
    button('Sweep now').click();
    await until(() => expect(toasts().at(-1)).toContain('The record-keeper is at work'));
    answer = { queued: false, reason: 'Nothing is new.' };
    await until(() => button('Sweep now').click());
    await until(() => expect(toasts()).toContain('Nothing is new.'));
  });

  it('reads only the ticked projects’ chats for a group', async () => {
    const at = '/api/v1/groups/g-1?action=history';
    const { element, sent, until } = await open(
      { [`GET ${at}`]: view({}, { sourceProjectIds: ['p-1'] }), [`PUT ${at}`]: view(), 'GET /api/v1/projects': { projects: [{ id: 'p-1', name: 'Harbour Lights' }, { id: 'p-2', name: 'The Mill' }] } },
      { ownerKind: 'group', ownerId: 'g-1' },
    );
    await until(() => expect(words(element.querySelector('fieldset'))).toContain('only these projects'));
    element.querySelectorAll<HTMLInputElement>('fieldset input')[1].click();
    await until(() => expect(sent()[0].body).toEqual({ sourceProjectIds: ['p-1', 'p-2'] }));
  });

  it('lists what awaits a reader: opened, reviewed, deleted, or cleared when its document is gone', async () => {
    const { element, sent, openTab, until } = await open({
      [`GET ${URL}`]: view({ filings: [entry('one'), entry('two', { documentPresent: false, itemCount: 1, origin: 'sweep' })] }),
      [FILING]: { ok: true },
    });
    expect(words(element)).toContain('History (2 awaiting)');
    const [one, two] = [...element.querySelectorAll('li')];
    expect(words(one)).toContain('one.md · 2 items · from a closed scene');
    expect(words(two)).toContain('The document is gone from the store.');
    button('Open', one).click();
    expect(openTab.mock.calls[0]).toMatchObject(['document-standalone', { mountPoint: 'mp', filePath: 'Knowledge/History/one.md', displayTitle: 'one.md' }]);
    button('Mark reviewed', one).click();
    await until(() => button('Clear', two).click());
    await until(() => expect(sent().map((r) => r.body)).toEqual([{ filingId: 'one', op: 'mark-reviewed' }, { filingId: 'two', op: 'clear' }]));
    await until(() => button('Delete', one).click());
    await until(() => button('Delete entry', dialog()!).click());
    await until(() => expect(sent().at(-1)?.body).toEqual({ filingId: 'one', op: 'delete' }));
  });

  it('amends the standing facts with the proposal as edited, and counts the words over the cap', async () => {
    const { element, sent, until, toasts } = await open({
      [`GET ${URL}`]: view({ filings: [proposal('The mill burned.')], standingCapWords: 4 }),
      [FILING]: { ok: true, outcome: 'accepted' },
    });
    expect(words(element.querySelector('[aria-label="Proposed changes"]'))).toBe('− The mill stands.+ The mill burned.');
    type(standing(element), 'The mill burned to the ground.');
    await until(() => expect(words(element)).toContain('6 words: over the 4-word cap.'));
    button('Accept').click();
    await until(() => expect(toasts()).toContain('The standing facts are amended.'));
    expect(sent()[0].body).toEqual({ filingId: 'f-1', op: 'accept', text: 'The mill burned to the ground.' });
  });

  it('keeps the operator’s wording when the proposal is drawn up afresh, where React drops it', async () => {
    let text = 'The mill burned.';
    const { element, until, toasts } = await open({
      [`GET ${URL}`]: () => view({ filings: [proposal(text)] }),
      [FILING]: () => ((text = 'The wharf and the mill burned.'), { ok: true, outcome: 'reproposed' }),
    });
    type(standing(element), 'The mill is ash.');
    await until(() => button('Accept').click());
    await until(() => expect(toasts()[0]).toContain('a fresh proposal awaits your eye'));
    await until(() => expect(standing(element).value).toBe('The wharf and the mill burned.'));
    expect(element.querySelector<HTMLTextAreaElement>('[aria-label="Your earlier wording"]')!.value).toBe('The mill is ash.');
  });
});
