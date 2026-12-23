import { ChangeDetectionStrategy, Component } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { InterventionHoldView, InterventionPreview, InterventionRunView } from '@/lib/pascal/intervention/view';

import { byText, clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { SALON_PIECES } from '../salon/salon-pieces';
import { SALON_LOADERS } from '../salon/salon-places';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, SalonServer, button, connectSession, openSalon, type SalonRequest } from '../salon/testing';
import { HeldRolls } from './held-rolls';

@Component({
  selector: 'qt-holding-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HeldRolls],
  template: `<qt-held-rolls />`,
  providers: [...SALON_PROVIDERS, { provide: SALON_LOADERS, useValue: SALON_PIECES }],
})
class HoldingSalon {
  readonly session = connectSession();
}

const runOf = (more: Partial<InterventionRunView> = {}): InterventionRunView => ({
  params: { bonus: 0 },
  rollForm: 'range',
  raw: 0.7,
  rollSpan: { min: 0, max: 1, maxExclusive: true },
  diceBreakdown: '',
  value: 70,
  valueSpan: { min: 0, max: 100, maxExclusive: true },
  outcomeIndex: 0,
  state: 'success',
  message: 'The house pays out.',
  title: 'Wager',
  visibility: 'public',
  announcer: 'pascal',
  effects: [],
  ...more,
});
const previewOf = (run: InterventionRunView, more: Partial<InterventionPreview> = {}): InterventionPreview => ({ run, staleAnswer: false, clampedParams: [], warnings: [], ...more }) as InterventionPreview;
const FIELDS: InterventionHoldView['eligible']['fields'] = ['roll', 'value', 'outcome', 'message', 'state', 'title', 'visibility', 'announcer'];
const holdOf = (id: string, more: Partial<InterventionHoldView> = {}): InterventionHoldView => ({
  id,
  tool: 'wager',
  title: `Wager ${id}`,
  characterName: 'Percival Quoin',
  entrance: 'llm',
  createdAt: 1000,
  eligible: { fields: FIELDS, params: [], effects: [] },
  hasCharacter: true,
  definition: {
    parameters: {},
    outcomes: [
      { when: { gte: 50 }, state: 'success', message: 'The house pays out.' },
      { when: true, state: 'failure', message: 'The house keeps it.' },
    ],
    effects: [],
    revealOdds: true,
    hasLlm: false,
  },
  baseline: previewOf(runOf({ title: `Wager ${id}` })),
  consults: [],
  ...more,
});

const at = (action: string) => `/api/v1/chats/${CHAT_ID}/custom-tools?action=${action}`;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const named = <E extends HTMLElement>(name: string) => dialog().querySelector<E>(`[aria-label="${name}"]`)!;
const labelled = <E extends HTMLElement>(text: string) => byText(text, dialog()).closest('label')!.querySelector<E>('input, select, textarea')!;
const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event('input'));
};
const pick = (field: HTMLSelectElement, value: string) => {
  field.value = value;
  field.dispatchEvent(new Event('change'));
};

async function open(holds: InterventionHoldView[], answers: Record<string, unknown> = {}) {
  let held = holds;
  const server = new SalonServer([], {}, {
    [`GET ${at('interventions')}`]: () => ({ holds: held }),
    [`POST ${at('intervention-preview')}`]: { preview: previewOf(runOf({ message: 'As reckoned.' })) },
    [`POST ${at('intervention-reask')}`]: { preview: previewOf(runOf({ message: 'As re-asked.' })), consults: [] },
    [`POST ${at('intervention-resolve')}`]: ({ body }: SalonRequest) => {
      held = held.filter((hold) => hold.id !== (body as { id: string }).id);
      return {};
    },
    ...answers,
  });
  const salon = await openSalon(HoldingSalon);
  if (holds.length > 0) await salon.until(() => expect(dialog()).not.toBeNull());
  const bodies = (action: string) => server.asked('POST', at(action)).map((asked) => asked.body);
  const announced = () => dialog().querySelector('[data-testid="intervention-preview"]')!.textContent;
  return { ...salon, server, bodies, announced };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a roll Pascal holds', () => {
  it('is shown as dealt, the oldest first, and only what its author lets be changed', async () => {
    const few = { eligible: { fields: ['outcome', 'message'], params: [], effects: [] } } as Partial<InterventionHoldView>;
    const { announced } = await open([holdOf('a', few), holdOf('b')]);
    expect(dialog().querySelector('h2')!.textContent).toBe('Pascal holds: Wager a');
    expect(dialog().textContent).toContain('called by Percival Quoin. The cards are dealt');
    expect(dialog().textContent).toContain('1 more waiting.');
    expect(announced()).toContain('The house pays out.');
    expect([...dialog().querySelectorAll('section h3')].map((h) => h.textContent)).toEqual(['The outcome', 'The message']);
  });

  it('says what could have been dealt', async () => {
    await open([holdOf('a')]);
    expect(dialog().querySelector('[data-testid="intervention-roll-span"]')!.textContent).toBe('The table draws 0 up to (not including) 1.');
    expect(dialog().querySelector('[data-testid="intervention-value-span"]')!.textContent).toBe('After the modifiers, it comes to 0 up to (not including) 100.');
  });

  it('has each change reckoned by the server, and is dealt with the changes', async () => {
    const { bodies, announced, until } = await open([holdOf('a')]);
    type(named('Message'), 'The house demurs.');
    [...dialog().querySelectorAll('button')].find((b) => b.textContent!.includes('→ failure'))!.click();
    expect(bodies('intervention-preview')).toEqual([]);
    const overrides = { message: 'The house demurs.', outcomeIndex: 1 };
    await until(() => expect(bodies('intervention-preview')).toEqual([{ id: 'a', overrides }]));
    await until(() => expect(announced()).toContain('As reckoned.'));
    expect(dialog().textContent).toContain('2 changes pinned');
    button(dialog(), 'Deal it').click();
    await until(() => expect(dialog()).toBeNull());
    expect(bodies('intervention-resolve')).toEqual([{ id: 'a', decision: { kind: 'deal', overrides } }]);
  });

  it('puts one change back without the others', async () => {
    const { bodies, until } = await open([holdOf('a')]);
    type(named('Message'), 'No.');
    pick(named('State'), 'info');
    await until(() => expect(dialog().querySelectorAll('.qt-intervention-reset')).toHaveLength(2));
    dialog().querySelector<HTMLElement>('.qt-intervention-reset')!.click();
    await until(() => expect(bodies('intervention-preview').at(-1)).toEqual({ id: 'a', overrides: { state: 'info' } }));
  });

  it('leaves a figure alone while it is typed, and shows the reckoned one after', async () => {
    const { bodies, until } = await open([holdOf('a')], { [`POST ${at('intervention-preview')}`]: { preview: previewOf(runOf({ value: 12.5 })) } });
    const value = () => labelled<HTMLInputElement>('Value after modifiers');
    type(value(), '');
    expect(value().value).toBe('');
    type(value(), '12.5');
    await until(() => expect(bodies('intervention-preview')).toEqual([{ id: 'a', overrides: { value: 12.5 } }]));
    type(value(), '');
    value().blur();
    await until(() => expect(value().value).toBe('12.5'));
  });

  it('shows the answer to the last question, though an earlier one comes later', async () => {
    const slow: Array<(answer: unknown) => void> = [];
    const { bodies, announced, until } = await open([holdOf('a')], { [`POST ${at('intervention-preview')}`]: () => new Promise((resolve) => slow.push(resolve)) });
    type(named('Message'), 'One');
    await until(() => expect(bodies('intervention-preview')).toHaveLength(1));
    type(named('Message'), 'Two');
    await until(() => expect(bodies('intervention-preview')).toHaveLength(2));
    slow[1]!({ preview: previewOf(runOf({ message: 'Two' })) });
    await until(() => expect(announced()).toContain('Two'));
    slow[0]!({ preview: previewOf(runOf({ message: 'One' })) });
    await until(() => expect(button(dialog(), 'Deal it').disabled).toBe(false));
    expect(announced()).toContain('Two');
  });

  it('stands as rolled, or is swept away once that is meant, and the next comes up', async () => {
    const { bodies, until } = await open([holdOf('a'), holdOf('b')]);
    button(dialog(), 'As rolled').click();
    await until(() => expect(dialog().querySelector('h2')!.textContent).toBe('Pascal holds: Wager b'));
    button(dialog(), 'Set the table aside').click();
    await until(() => button(dialog(), 'Keep the table').click());
    await until(() => button(dialog(), 'Set the table aside').click());
    await until(() => button(dialog(), 'Set it aside').click());
    await until(() => expect(dialog()).toBeNull());
    expect(bodies('intervention-resolve')).toEqual([{ id: 'a', decision: { kind: 'as-rolled' } }, { id: 'b', decision: { kind: 'veto' } }]);
  });

  it('waits still when it could not be settled, with its changes', async () => {
    const { toasts, until } = await open([holdOf('a')], { [`POST ${at('intervention-resolve')}`]: () => jsonResponse({ error: 'Pascal is out.' }, 500) });
    type(named('Message'), 'Mine.');
    button(dialog(), 'Deal it').click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('Pascal is out.'));
    await until(() => expect(button(dialog(), 'Deal it').disabled).toBe(false));
    expect(named<HTMLTextAreaElement>('Message').value).toBe('Mine.');
  });

  it('has dice, a face at a time', async () => {
    const dice = runOf({ rollForm: 'dice', notation: '2d6', diceRolls: [3, 4], diceBreakdown: '2d6: [3, 4] = 7', rollSpan: { min: 2, max: 12 }, valueSpan: { min: 2, max: 12 } });
    const hold = holdOf('a');
    const { bodies, until } = await open([{ ...hold, definition: { ...hold.definition, diceSides: 6 }, baseline: previewOf(dice) }]);
    expect(dialog().textContent).toContain('2d6 can come to 2 to 12, each die 1 to 6.');
    type(named('Die 2'), '');
    type(named('Die 2'), '6');
    await until(() => expect(bodies('intervention-preview')).toEqual([{ id: 'a', overrides: { dice: [3, 6] } }]));
  });

  it('lets its parameters be changed, and says when one was held to its bounds', async () => {
    const hold = holdOf('a', { eligible: { fields: [], params: ['bonus', 'loud'], effects: [] } });
    hold.definition.parameters = { bonus: { type: 'integer', default: 0, min: 0, max: 5 }, loud: { type: 'boolean', default: false } } as never;
    hold.baseline = previewOf(runOf({ params: { bonus: 0, loud: false } }));
    const { bodies, until } = await open([hold], { [`POST ${at('intervention-preview')}`]: { preview: previewOf(runOf({ params: { bonus: 5, loud: false } }), { clampedParams: ['bonus'] }) } });
    expect(dialog().textContent).toContain('integer · 0–5');
    type(dialog().querySelector<HTMLInputElement>('#intervention-a-bonus')!, '9');
    await until(() => expect(bodies('intervention-preview')).toEqual([{ id: 'a', overrides: { params: { bonus: 9 } } }]));
    await until(() => expect(dialog().textContent).toContain('Held to the declared bounds: bonus.'));
    expect(dialog().textContent).toContain('dealt: bonus 0, loud false');
  });

  it('lets a consequence be mended, stopped, or left to the table', async () => {
    const effect = { index: 0, kind: 'write', label: 'purse', fired: true, value: 3 } as const;
    const hold = holdOf('a', { eligible: { fields: [], params: [], effects: [0] }, baseline: previewOf(runOf({ effects: [effect] })) });
    const { bodies, until } = await open([hold], { [`POST ${at('intervention-preview')}`]: { preview: previewOf(runOf({ effects: [effect] })) } });
    // Typed a key at a time, "1." is not made "1" under the hand.
    for (const text of ['1', '1.', '1.5']) {
      type(named('Effect 1 value'), text);
      await until(() => expect(named<HTMLInputElement>('Effect 1 value').value).toBe(text));
    }
    await until(() => expect(bodies('intervention-preview').at(-1)).toEqual({ id: 'a', overrides: { effects: { 0: { mode: 'auto', value: 1.5 } } } }));
    dialog().querySelector<HTMLElement>('.qt-intervention-reset')!.click();
    await until(() => pick(named('Effect 1 mode'), 'off'));
    await until(() => expect(bodies('intervention-preview').at(-1)).toEqual({ id: 'a', overrides: { effects: { 0: { mode: 'off' } } } }));
    pick(named('Effect 1 mode'), 'auto');
    await until(() => expect(dialog().querySelector('.qt-intervention-reset')).toBeNull());
  });

  it('says when an answer no longer fits its question, and asks again', async () => {
    const hold = holdOf('a');
    hold.definition.hasLlm = true;
    const { bodies, announced, until } = await open([hold], { [`POST ${at('intervention-preview')}`]: { preview: previewOf(runOf(), { staleAnswer: true }) } });
    expect(dialog().textContent).toContain('The oracle’s answer still fits the question.');
    pick(named('State'), 'info');
    await until(() => expect(dialog().textContent).toContain('its answer was given to a different question.'));
    button(dialog(), 'Re-ask').click();
    await until(() => expect(announced()).toContain('As re-asked.'));
    expect(bodies('intervention-reask')).toEqual([{ id: 'a', overrides: { state: 'info' } }]);
  });

  it('shows the oracle’s work while it is asked again', async () => {
    const hold = holdOf('a');
    hold.definition.hasLlm = true;
    let answer = (_: unknown) => {};
    const { until } = await open([hold], {
      [`POST ${at('intervention-reask')}`]: () => new Promise((resolve) => (answer = resolve)),
      [`GET /api/v1/system/agent-runs?scope=${CHAT_ID}`]: { runs: [{ id: 'r', scope: CHAT_ID, kind: 'carina', actor: 'Inez Marrow', subject: null, startedAt: 1, toolCalls: [], reasoning: '' }] },
    });
    const log = () => dialog().querySelector('[aria-label="Enquiries under way"]');
    expect(log()).toBeNull();
    button(dialog(), 'Re-ask').click();
    await until(() => expect(log()?.textContent).toContain('Inez Marrow is looking into the matter'));
    // In the flow of the dialog, not the band that crosses the Salon.
    expect(log()!.className).toBe('qt-agent-run-log');
    answer({ preview: previewOf(runOf({ message: 'As re-asked.' })), consults: [] });
    await until(() => expect(log()).toBeNull());
  });

  it('shows the fresh answer with nothing changed (#244), in the place of one written by hand', async () => {
    const hold = holdOf('a', { eligible: { fields: ['llmPrompt', 'llmAnswer'], params: [], effects: [] } });
    hold.definition.hasLlm = true;
    hold.baseline = previewOf(runOf({ llm: { ok: true, output: 'Perhaps.', prompt: 'Will it?' } }), { promptNow: 'Will it?' } as Partial<InterventionPreview>);
    const { announced, until } = await open([hold], { [`POST ${at('intervention-preview')}`]: { preview: previewOf(runOf({ message: 'As re-asked.', llm: { ok: true, output: 'Yes.', prompt: 'Will it?' } })) } });
    expect(labelled<HTMLTextAreaElement>('Prompt').value).toBe('Will it?');
    type(named('Answer'), 'Never.');
    button(dialog(), 'Re-ask').click();
    await until(() => expect(announced()).toContain('As re-asked.'));
    named('Answer').blur();
    await until(() => expect(named<HTMLTextAreaElement>('Answer').value).toBe('Yes.'));
    expect(dialog().textContent).not.toContain('pinned');
  });

  it('is nothing at all when none is held', async () => {
    const { server } = await open([]);
    await vi.waitFor(() => expect(server.asked('GET', at('interventions'))).toHaveLength(1));
    expect(dialog()).toBeNull();
  });
});
