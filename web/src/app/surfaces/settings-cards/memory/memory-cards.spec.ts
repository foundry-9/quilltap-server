import { type Type } from '@angular/core';

import { laySettingsOver } from '@/lib/settings/chat-settings-row';

import { clearBody } from '../../../testing/dom';
import { jsonResponse, type RecordedRequest, type RouteAnswer } from '../../../testing/query-harness';
import { button, hasButton, mountSettings, type } from '../../settings/spec-harness';
import { SPOKEN, blur, choose, control } from '../card-spec-harness';
import { ConversationSummaryRegenerateCard } from './conversation-summary-regenerate-card';
import { MemoryBackfillCard } from './memory-backfill-card';
import { MemoryExtractionGrainCard } from './memory-extraction-grain-card';
import { MemoryMaintenanceCard } from './memory-maintenance-card';
import { MemoryRecallCard } from './memory-recall-card';
import { MemoryRegenerateCard } from './memory-regenerate-card';

const BASE = '/api/v1/memories?action=';
const CHAR = '550e8400-e29b-41d4-a716-446655440001';
const MAINTENANCE = { enabled: true, perCharacterCap: 2000, perCharacterCapOverrides: {}, phases: { foldNearDuplicates: true, demote: true, retire: true } };
const CONSOLIDATION = {
  enabled: false, connectionProfileId: 'left-long-ago', clusterThreshold: 0.72, tfidfClusterThreshold: 0.3, minClusterSize: 3,
  maxClusterSize: 30, matureAfterDays: 7, maxClustersPerRun: 40, watermark: 150, coldRetentionDays: 90,
};

/** A settings document that keeps what is posted to it. */
function documentRoutes(action: string, first: object, refuse?: string): Record<string, RouteAnswer> {
  let settings = first;
  return {
    [`GET ${BASE}${action}`]: () => ({ settings }),
    [`POST ${BASE}${action}`]: ({ body }: RecordedRequest) => {
      if (refuse) return jsonResponse({ error: refuse }, 400);
      settings = laySettingsOver(settings, body as object);
      return { settings };
    },
  };
}
const posted = (requests: readonly RecordedRequest[], action: string) =>
  requests.filter((one) => one.method === 'POST' && one.url === `${BASE}${action}`).map((one) => one.body);

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the Maintenance card', () => {
  const mounted = (maintenance: object = MAINTENANCE) =>
    mountSettings(MemoryMaintenanceCard, {
      providers: [SPOKEN],
      routes: {
        ...documentRoutes('maintenance-config', maintenance),
        ...documentRoutes('consolidation-config', CONSOLIDATION),
        [`GET ${BASE}character-memory-counts`]: { characters: [{ id: CHAR, name: 'Ariadne', demotable: 2100, protected: 5 }] },
        [`GET ${BASE}maintenance-status`]: {
          ledger: [
            {
              characterId: CHAR,
              lastRun: { demote: { at: '2026-10-13T10:00:00.000Z', reason: 'watermark' } },
              lastSummary: {
                characterId: CHAR, reason: 'watermark', dryRun: false, finishedAt: '2026-10-13T10:00:00.000Z', durationMs: 50, phases: [],
                demote: { cap: 2000, hotTotal: 2105, demotable: 2100, protected: 5, excess: 100, demoted: 100, highestScoreDemoted: 0.2 },
              },
              lastDemotion: null,
            },
          ],
        },
      },
    });

  it('saves one phase as a phases patch, and consolidation through its own document', async () => {
    const { requests, until } = await mounted();
    await until(() => expect(control('Demote over the cap').checked).toBe(true));
    control('Demote over the cap').click();
    await until(() => expect(posted(requests, 'maintenance-config')).toEqual([{ phases: { demote: false } }]));
    await until(() => expect(control('Consolidate').disabled).toBe(false));
    control('Consolidate').click();
    await until(() => expect(posted(requests, 'consolidation-config')).toEqual([{ enabled: true }]));
  });

  it('clears the archive retention with a blank, as null', async () => {
    const { requests, until } = await mounted();
    await until(() => expect(control('Archive retention').value).toBe('90'));
    type(control('Archive retention'), '');
    blur(control('Archive retention'));
    await until(() => expect(posted(requests, 'consolidation-config')).toEqual([{ coldRetentionDays: null }]));
  });

  it('saves the cap on leaving the field, and one character’s own', async () => {
    const { requests, until } = await mounted();
    await until(() => expect(control('Per-character cap').value).toBe('2000'));
    type(control('Per-character cap'), '3000');
    blur(control('Per-character cap'));
    await until(() => expect(posted(requests, 'maintenance-config')).toEqual([{ perCharacterCap: 3000 }]));
    button(/Per-character overrides/).click();
    await until(() => expect(control('Cap override for Ariadne').disabled).toBe(false));
    type(control('Cap override for Ariadne'), '500');
    blur(control('Cap override for Ariadne'));
    await until(() => expect(posted(requests, 'maintenance-config')[1]).toEqual({ perCharacterCapOverrides: { [CHAR]: 500 } }));
  });

  it('posts only the character whose cap was changed, and null for one that is cleared', async () => {
    const { requests, until } = await mounted({ ...MAINTENANCE, perCharacterCapOverrides: { [CHAR]: 500, 'someone-else': 900 } });
    await until(() => expect(hasButton(/Per-character overrides \(2 active\)/)).toBe(true));
    button(/Per-character overrides/).click();
    await until(() => expect(control('Cap override for Ariadne').value).toBe('500'));
    type(control('Cap override for Ariadne'), '700');
    blur(control('Cap override for Ariadne'));
    await until(() => expect(posted(requests, 'maintenance-config')).toEqual([{ perCharacterCapOverrides: { [CHAR]: 700 } }]));
    await until(() => expect(control('Cap override for Ariadne').disabled).toBe(false));
    type(control('Cap override for Ariadne'), '');
    blur(control('Cap override for Ariadne'));
    await until(() => expect(posted(requests, 'maintenance-config')[1]).toEqual({ perCharacterCapOverrides: { [CHAR]: null } }));
  });

  it('writes the ledger by name, and owns up to a profile that has gone', async () => {
    const { element, until } = await mounted();
    await until(() => expect(element.textContent).toContain('100 archived (2100/2000 counted)'));
    expect(element.textContent).toContain('Ariadne');
    button(/Consolidation particulars/).click();
    await until(() => expect(element.textContent).toContain('(a profile that has since left the building)'));
    type(control('Smallest cluster'), '1');
    blur(control('Smallest cluster'));
    await until(() => expect(control('Smallest cluster').value).toBe('3'));
  });

  it('opens a run by hand, for any character, and forgets it when it is closed', async () => {
    const { until } = await mounted();
    await until(() => expect(hasButton('Run maintenance…')).toBe(true));
    button('Run maintenance…').click();
    await until(() => expect(document.querySelector('#maintenance-target')).not.toBeNull());
    document.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
    await until(() => expect(document.querySelector('qt-settings-card-part')).toBeNull());
  });
});

describe('the Recall card', () => {
  const RECALL = { scopePolicy: 'down-weight', expandRelated: false, perTurnConversationSummaries: false };

  it('keeps a saved change', async () => {
    const { requests, until } = await mountSettings(MemoryRecallCard, { providers: [SPOKEN], routes: documentRoutes('recall-config', RECALL) });
    await until(() => expect(control<HTMLSelectElement>('Cross-project memories:').value).toBe('down-weight'));
    choose(control<HTMLSelectElement>('Cross-project memories:'), 'exclude');
    await until(() => expect(posted(requests, 'recall-config')).toEqual([{ scopePolicy: 'exclude' }]));
    await until(() => expect(control<HTMLSelectElement>('Cross-project memories:').value).toBe('exclude'));
  });

  it('puts back what was in force when the save fails', async () => {
    const { element, until } = await mountSettings(MemoryRecallCard, { providers: [SPOKEN], routes: documentRoutes('recall-config', RECALL, 'The shelf is stuck.') });
    await until(() => expect(control('Follow the threads between memories').checked).toBe(false));
    control('Follow the threads between memories').click();
    await until(() => expect(element.textContent).toContain('The shelf is stuck.'));
    expect(control('Follow the threads between memories').checked).toBe(false);
  });
});

it('the Extraction Grain card refuses a floor out of range and rests what the pass does not use', async () => {
  const { element, requests, until } = await mountSettings(MemoryExtractionGrainCard, {
    providers: [SPOKEN],
    routes: {
      ...documentRoutes('extraction-mode-config', { otherPass: 'hybrid', perTurnOtherFloor: 0.6, foldCandidatesPerSubject: 4 }),
      ...documentRoutes('extraction-limits', {}),
    },
  });
  await until(() => expect(control('Per-turn importance floor').value).toBe('0.6'));
  type(control('Per-turn importance floor'), '3');
  blur(control('Per-turn importance floor'));
  await until(() => expect(element.textContent).toContain('The per-turn floor must be between 0 and 1'));
  expect(control('Per-turn importance floor').value).toBe('0.6');
  type(control('Per-turn importance floor'), '0.8');
  blur(control('Per-turn importance floor'));
  await until(() => expect(posted(requests, 'extraction-mode-config')).toEqual([{ perTurnOtherFloor: 0.8 }]));
});

it('the Extraction Grain card takes a blank for no change, and a typed 0 for 0', async () => {
  const { element, requests, until } = await mountSettings(MemoryExtractionGrainCard, {
    providers: [SPOKEN],
    routes: {
      ...documentRoutes('extraction-mode-config', { otherPass: 'hybrid', perTurnOtherFloor: 0.6, foldCandidatesPerSubject: 4 }),
      ...documentRoutes('extraction-limits', {}),
    },
  });
  for (const [label, stored] of [['Per-turn importance floor', '0.6'], ['Fold candidates per subject', '4']] as const) {
    await until(() => expect(control(label).value).toBe(stored));
    type(control(label), '');
    blur(control(label));
    await until(() => expect(control(label).value).toBe(stored));
  }
  expect(posted(requests, 'extraction-mode-config')).toEqual([]);
  expect(element.textContent).not.toContain('must be');
  type(control('Per-turn importance floor'), '0');
  blur(control('Per-turn importance floor'));
  await until(() => expect(posted(requests, 'extraction-mode-config')).toEqual([{ perTurnOtherFloor: 0 }]));
});

describe('a memory settings document', () => {
  const DOCUMENTS = ['maintenance-config', 'consolidation-config', 'recall-config', 'extraction-mode-config', 'extraction-limits-config'];
  const CARDS = [
    ['Maintenance', MemoryMaintenanceCard, ['maintenance settings', 'consolidation settings']],
    ['Recall', MemoryRecallCard, ['recall settings']],
    ['Extraction Grain', MemoryExtractionGrainCard, ['extraction settings', 'extraction limits']],
  ] as const;
  const around = {
    [`GET ${BASE}character-memory-counts`]: { characters: [] },
    [`GET ${BASE}maintenance-status`]: { ledger: [] },
  };

  it.each(CARDS)('is not shown as its defaults when it cannot be read: the %s card (S1.P14)', async (_name, card, nouns) => {
    const { element, until } = await mountSettings(card as Type<unknown>, {
      providers: [SPOKEN],
      routes: { ...around, ...Object.fromEntries(DOCUMENTS.map((action) => [`GET ${BASE}${action}`, () => jsonResponse({ error: 'The archives declined to open.' }, 503)])) },
    });
    for (const noun of nouns) await until(() => expect(element.textContent).toContain(`Failed to load ${noun}`));
    expect(element.querySelectorAll('input, select')).toHaveLength(0);
  });

  it('that was damaged says so, and is saved as shown', async () => {
    let damaged = true;
    const settings = { scopePolicy: 'exclude', expandRelated: false, perTurnConversationSummaries: false };
    const { element, requests, until } = await mountSettings(MemoryRecallCard, {
      providers: [SPOKEN],
      routes: {
        [`GET ${BASE}recall-config`]: () => ({ settings, ...(damaged ? { damaged } : {}) }),
        [`POST ${BASE}recall-config`]: () => {
          damaged = false;
          return { settings };
        },
      },
    });
    await until(() => expect(element.querySelector('[role="status"]')?.textContent ?? '').toContain('damaged'));
    button('Save as shown', element).click();
    // No field is sent: the server keeps what it could salvage, which is what is shown.
    await until(() => expect(posted(requests, 'recall-config')).toEqual([{}]));
    await until(() => expect(element.querySelector('[role="status"]')).toBeNull());
    expect(control<HTMLSelectElement>('Cross-project memories:').value).toBe('exclude');
  });
});

describe('the background jobs', () => {
  it('backfill what lacks an embedding, or say there is nothing to do', async () => {
    let remaining = 12;
    const { requests, until } = await mountSettings(MemoryBackfillCard, {
      providers: [SPOKEN],
      routes: {
        [`GET ${BASE}backfill-embeddings`]: () => ({ progress: { remaining, inFlight: 0 } }),
        [`POST ${BASE}backfill-embeddings`]: () => {
          remaining = 0;
          return { enqueued: 12 };
        },
      },
    });
    await until(() => expect(hasButton('Backfill up to 500 memories')).toBe(true));
    button('Backfill up to 500 memories').click();
    await until(() => expect(button('Nothing to backfill').disabled).toBe(true));
    expect(posted(requests, 'backfill-embeddings')).toEqual([{ batchSize: 500 }]);
  });

  it('tell what is under way before every memory is rebuilt', async () => {
    const { element, until } = await mountSettings(MemoryRegenerateCard, {
      providers: [SPOKEN],
      routes: { [`GET ${BASE}regenerate-all`]: { inFlight: 3, inFlightFanOut: 1, inFlightWipes: 1, inFlightExtractions: 2 } },
    });
    await until(() => expect(element.textContent).toContain('In flight: 1 fan-out (building chat list), 1 chat wipe, 2 extractions.'));
  });

  it('offer to rebuild the summaries', async () => {
    const { element } = await mountSettings(ConversationSummaryRegenerateCard, { providers: [SPOKEN] });
    expect(element.querySelector('button')).not.toBeNull();
  });
});
