/** The gate and the outcome table. The counterpart of `workbench-editing-fixes` (#266, #314) and `shared-parts`. */

import { MAX_OUTCOMES } from '@/lib/pascal/custom-tool.types';

import { clearBody, pressKey } from '../../testing/dom';
import { GateSection } from './gate-section';
import { OutcomesSection } from './outcomes-section';
import { allNamed, choose, dialog, named, openSection, press, spell, tool, type, words } from './testing';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the outcome table', () => {
  it('lets a key be typed through one another chip holds, and says so meanwhile (#266)', async () => {
    const { draft, redraw, store } = await openSection(OutcomesSection, tool());
    store.change((held) => ({
      ...held,
      outcomes: held.outcomes.map((row, i) =>
        i === 0
          ? { ...row, conditions: [...row.conditions, { id: 'second', subject: { kind: 'metadata', key: '' }, comparator: 'gte', operand: { kind: 'number', text: '1' } }] }
          : row,
      ),
    }));
    await redraw();
    const key = allNamed('Metadata key')[1];
    await spell(key, 'hp', redraw);
    expect(key.value).toBe('hp');
    expect(words()).toContain('A line can test ≥ on metadata "hp" only once.');
    await spell(key, 'hp_max', redraw);
    expect(words()).not.toContain('only once');
    expect(draft().outcomes[0].conditions[1].subject).toEqual({ kind: 'metadata', key: 'hp_max' });
  });

  it('refuses a choice that repeats a test of its line, and the list goes back to what stands', async () => {
    const { draft, redraw } = await openSection(OutcomesSection, tool({ outcomes: [{ when: { gte: 1, lte: 9 }, message: 'a', state: 'info' }, { when: true, message: 'b', state: 'info' }] }));
    const second = allNamed<HTMLSelectElement>('Comparator')[1];
    choose(second, 'gte');
    await redraw();
    expect(words()).toContain('A line can test ≥ on the value only once.');
    expect(second.value).toBe('lte');
    expect(draft().outcomes[0].conditions.map((chip) => chip.comparator)).toEqual(['gte', 'lte']);
    // On a line of its own it may.
    press('Joined by AND — switch to OR');
    await redraw();
    choose(allNamed('Comparator')[1], 'gte');
    await redraw();
    expect(draft().outcomes[0].conditions.map((chip) => chip.comparator)).toEqual(['gte', 'gte']);
    expect(document.querySelectorAll('.border-t.pt-1')).toHaveLength(1);
  });

  it('makes the comparator and the operand fit a new subject', async () => {
    const { draft, redraw } = await openSection(
      OutcomesSection,
      tool({ parameters: { quiet: { type: 'boolean', default: false } }, outcomes: [{ when: { gte: 3 }, message: 'a', state: 'info' }, { when: true, message: 'b', state: 'info' }] }),
    );
    choose(named('Condition subject'), 'param:quiet');
    await redraw();
    expect(draft().outcomes[0].conditions[0]).toMatchObject({ comparator: 'eq', operand: { kind: 'boolean', value: true } });
    expect([...named<HTMLSelectElement>('Comparator').options].map((option) => option.value)).toEqual(['eq', 'neq']);
    choose(named('Condition subject'), 'inventory');
    await redraw();
    expect([...named<HTMLSelectElement>('Inventory state').options].map((option) => option.value)).toEqual(['equipped', 'carried', 'reachable', 'absent']);
    choose(named('Condition subject'), 'inventoryAggregate');
    await redraw();
    choose(named('Insert an aggregate key'), 'owned.metadata.<key>.sum');
    await redraw();
    expect(named('Inventory aggregate key').value).toBe('owned.metadata.key.sum');
    expect(named<HTMLSelectElement>('Insert an aggregate key').value).toBe('');
  });

  it('names a subject that is no longer on offer instead of the first that is', async () => {
    const { redraw, store } = await openSection(
      OutcomesSection,
      tool({
        parameters: { bonus: { type: 'number', default: 0 } },
        llm: { prompt: 'Well?', errorMessage: 'Silence.' },
        outcomes: [{ when: { params: { bonus: { gte: 1 } }, llm: { contains: 'yes' } }, message: 'a', state: 'info' }, { when: true, message: 'b', state: 'info' }],
      }),
    );
    store.patch({ llmEnabled: false, parameters: [] });
    await redraw();
    expect(allNamed<HTMLSelectElement>('Condition subject').map((select) => select.selectedOptions[0].label).sort()).toEqual(['Consult answer', 'Parameter: bonus']);
  });

  it('compares with a parameter that will do, and goes back to a blank of the right kind', async () => {
    const { draft, redraw } = await openSection(
      OutcomesSection,
      tool({ parameters: { bonus: { type: 'number', default: 0 }, word: { type: 'string', default: '' } }, outcomes: [{ when: { gte: 3 }, message: 'a', state: 'info' }, { when: true, message: 'b', state: 'info' }] }),
    );
    press('Toggle operand between a literal and a parameter reference');
    await redraw();
    expect(draft().outcomes[0].conditions[0].operand).toEqual({ kind: 'param', name: 'bonus' });
    expect([...named<HTMLSelectElement>('Operand parameter').options].map((option) => option.value)).toEqual(['bonus']);
    press('Toggle operand between a literal and a parameter reference');
    await redraw();
    expect(draft().outcomes[0].conditions[0].operand).toEqual({ kind: 'number', text: '' });
    await spell(named('Operand number'), '1.5', redraw);
    expect(named('Operand number').value).toBe('1.5');
  });

  it('adds above the catch-all, moves a row, and never past it', async () => {
    const { draft, redraw } = await openSection(OutcomesSection, tool());
    press(`Add outcome (3/${MAX_OUTCOMES})`);
    await redraw();
    expect(draft().outcomes.map((row) => row.message)).toEqual(['Hale.', 'Middling.', '', 'Wan.']);
    expect(allNamed<HTMLButtonElement>('Move outcome 3 down')[0].disabled).toBe(true);
    press('Move outcome 2 up');
    await redraw();
    expect(draft().outcomes.map((row) => row.message)).toEqual(['Middling.', 'Hale.', '', 'Wan.']);
    press('Delete outcome 1');
    await redraw();
    expect(draft().outcomes.map((row) => row.message)).toEqual(['Hale.', '', 'Wan.']);
    expect(words()).toContain('∞otherwise');
  });

  it('opens the Insert value menu on its first entry, and Escape goes back to the button (#314)', async () => {
    const { redraw } = await openSection(OutcomesSection, tool());
    const button = [...document.querySelectorAll('button')].find((one) => words(one) === 'Insert value ▾')!;
    button.focus();
    button.click();
    await redraw();
    const items = [...document.querySelectorAll('[role="menuitem"]')];
    expect(document.activeElement).toBe(items[0]);
    pressKey('ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    pressKey('Escape');
    await redraw();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('puts a value where the caret was left, and one with a key asks for it', async () => {
    const { draft, redraw, until } = await openSection(OutcomesSection, tool());
    const box = allNamed<HTMLTextAreaElement>('Outcome message')[0];
    box.setSelectionRange(0, 0);
    const insert = async (label: string) => {
      [...document.querySelectorAll('button')].find((one) => words(one) === 'Insert value ▾')!.click();
      await redraw();
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => words(one) === label)!.click();
      await redraw();
    };
    await insert('Raw roll');
    expect(draft().outcomes[0].message).toBe('{{roll}}Hale.');
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe('{{roll}}'.length);
    await insert('Metadata key…');
    const field = dialog().querySelector('input')!;
    // The key this tool already tests is offered.
    expect(field.value).toBe('hp');
    press('OK', dialog());
    await until(() => expect(draft().outcomes[0].message).toBe('{{roll}}{{metadata.hp}}Hale.'));
  });

  it('offers a brief once a model is consulted, and lights the row a roll landed on', async () => {
    const { redraw, store } = await openSection(OutcomesSection, tool());
    expect(allNamed('Outcome brief for the LLM consult')).toHaveLength(0);
    store.patch({ llmEnabled: true });
    store.litOutcomeId.set(store.draft().outcomes[1].id);
    await redraw();
    expect(allNamed('Outcome brief for the LLM consult')).toHaveLength(3);
    const rows = [...document.querySelectorAll('.qt-pascal-result')];
    expect(rows.map((row) => row.classList.contains('qt-highlight'))).toEqual([false, true, false]);
  });
});

describe('the gate', () => {
  const GATED = tool({ availableWhen: { metadata: { hp: { gte: 5 } } } });

  it('keeps its tests when "only if" becomes "not if"', async () => {
    const { draft, redraw } = await openSection(GateSection, GATED);
    expect(words()).toContain('Offered only to a character whose sheet passes the tests below:');
    press('Do not show if…');
    await redraw();
    expect(draft().gateMode).toBe('withheld');
    expect(draft().gateConditions).toHaveLength(1);
    expect(words()).toContain('Withheld from a character whose sheet passes the tests below:');
  });

  it('adds a test, and holds a line to one of each', async () => {
    const { draft, redraw } = await openSection(GateSection, GATED);
    press('add condition');
    await redraw();
    const key = allNamed('Metadata key')[1];
    expect(key.classList).toContain('qt-input-error');
    await spell(key, 'hp', redraw);
    choose(allNamed('Comparator')[1], 'gte');
    await redraw();
    expect(words()).toContain('A line of the gate can test “hp” with ≥ only once.');
    expect(allNamed<HTMLSelectElement>('Comparator')[1].value).toBe('eq');
    allNamed('Remove this condition')[1].click();
    await redraw();
    expect(draft().gateConditions).toHaveLength(1);
    expect(words()).not.toContain('only once');
  });

  it('tests an object’s state from the four there are', async () => {
    const { draft, redraw } = await openSection(GateSection, GATED);
    choose(named('Gate subject'), 'inventory');
    await redraw();
    expect([...named<HTMLSelectElement>('Comparator').options].map((option) => option.value)).toEqual(['eq', 'neq']);
    choose(named('Inventory state'), 'carried');
    await redraw();
    type(named('Inventory object reference'), 'Excalibur');
    await redraw();
    expect(draft().gateConditions[0]).toMatchObject({ subject: 'inventory', key: 'Excalibur', operand: { kind: 'string', text: 'carried' } });
  });
});
