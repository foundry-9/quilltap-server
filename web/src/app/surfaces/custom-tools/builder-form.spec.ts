/** The form's column: what the tool is, its parameters, its roll and its oracle. The counterpart of `workbench-llm`, `workbench-research-file` and `workbench-intervention`. */

import { clearBody } from '../../testing/dom';
import { BuilderForm } from './builder-form';
import { allNamed, choose, dialog, named, openSection, press, spell, tool, type, words } from './testing';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

const open = (more: Record<string, unknown> = {}) => openSection(BuilderForm, tool(more));

const PARAMS = {
  parameters: { bonus: { type: 'number', default: 1 }, grit: { type: 'number', default: 2 } },
  roll: { min: 1, max: { $param: 'bonus' }, offset: { $param: 'grit' } },
  outcomes: [{ when: true, message: 'Bonus {{params.bonus}}, grit {{params.grit}}.', state: 'info' }],
};

describe('the tool itself', () => {
  it('makes the name of a new tool from its title, until the name is typed', async () => {
    const { draft, redraw } = await openSection(BuilderForm, null);
    type(named('Title'), 'Force the Lock');
    await redraw();
    expect(draft().name).toBe('force_the_lock');

    type(named('Name'), 'My Tool!');
    await redraw();
    expect(draft().name).toBe('mytool');
    expect(named('Name').value).toBe('mytool');
  });

  it('puts back a letter the name may not hold even when the name is unchanged by it', async () => {
    const { redraw } = await open();
    const name = named('Name');
    name.value = 'vig!our';
    name.setSelectionRange(4, 4);
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await redraw();
    expect(name.value).toBe('vigour');
    expect(name.selectionStart).toBe(3);
  });

  it('shows the hold dialog’s hands only while each roll is held, and keeps what they were set to', async () => {
    const { draft, redraw } = await open();
    expect(allNamed('Show the title in the hold dialog')).toHaveLength(0);
    named('Let me take a hand in each roll').click();
    await redraw();
    const hand = named('Show the title in the hold dialog');
    expect(hand.title).toBe('Show the title in the hold dialog (shown)');
    hand.click();
    await redraw();
    expect(draft().intervention.fields.title).toBe(false);
    expect(named('Show the title in the hold dialog').getAttribute('aria-pressed')).toBe('false');
    named('Let me take a hand in each roll').click();
    await redraw();
    expect(draft().intervention.fields.title).toBe(false);
  });

  it('adds a trigger phrase with Enter and takes it off with its cross', async () => {
    const { draft, redraw } = await open();
    const field = document.querySelector<HTMLInputElement>('#wb-trigger-phrase')!;
    type(field, ' open sesame ');
    await redraw();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await redraw();
    expect(draft().triggers).toEqual(['open sesame']);
    expect(field.value).toBe('');
    press('Remove trigger phrase open sesame');
    await redraw();
    expect(draft().triggers).toEqual([]);
  });
});

describe('the parameters', () => {
  it('carry a new name to everything that used the old one, when the field is left', async () => {
    const { draft, redraw } = await open(PARAMS);
    const [bonus] = allNamed('Parameter name');
    await spell(bonus, 'edge', redraw);
    expect(draft().rollRange.max).toEqual({ kind: 'param', name: 'bonus' });
    bonus.blur();
    await redraw();
    expect(draft().parameters[0].name).toBe('edge');
    expect(draft().rollRange.max).toEqual({ kind: 'param', name: 'edge' });
    expect(draft().outcomes[0].message).toBe('Bonus {{params.edge}}, grit {{params.grit}}.');
  });

  it('keep what refers to them when a name is cleared, and left, before the next is typed', async () => {
    const { draft, redraw } = await open(PARAMS);
    const [bonus] = allNamed('Parameter name');
    type(bonus, '');
    bonus.blur();
    await redraw();
    expect(draft().outcomes[0].message).toContain('{{params.bonus}}');
    type(bonus, 'edge');
    bonus.blur();
    await redraw();
    expect(draft().rollRange.max).toEqual({ kind: 'param', name: 'edge' });
  });

  it('do not take over another’s references by passing through its name', async () => {
    const { draft, redraw } = await open(PARAMS);
    const [bonus] = allNamed('Parameter name');
    type(bonus, 'grit');
    bonus.blur();
    await redraw();
    expect(draft().rollRange.max).toEqual({ kind: 'param', name: 'bonus' });
    type(bonus, 'edge');
    bonus.blur();
    await redraw();
    expect(draft().rollRange.max).toEqual({ kind: 'param', name: 'edge' });
    expect(draft().rollRange.offset).toEqual({ kind: 'param', name: 'grit' });
  });

  it('say where one is used before it is deleted', async () => {
    const { draft, redraw, until } = await open(PARAMS);
    allNamed('Delete this parameter')[0].click();
    await until(() => expect(words(dialog())).toContain('"bonus" is referenced here:'));
    expect(words(dialog())).toContain('roll max');
    press('Cancel', dialog());
    await redraw();
    expect(draft().parameters).toHaveLength(2);
    allNamed('Delete this parameter')[0].click();
    await until(() => press('Delete parameter', dialog()));
    await until(() => expect(draft().parameters).toHaveLength(1));
    expect(draft().rollRange.max).toEqual({ kind: 'param', name: 'bonus' });
  });

  it('show a number as it is typed: 1.0 stays, and 1.5 is not 15', async () => {
    const { draft, redraw } = await open(PARAMS);
    const field = named('Default');
    await spell(field, '1.0', redraw);
    expect(field.value).toBe('1.0');
    await spell(field, '1.5', redraw);
    expect(field.value).toBe('1.5');
    expect(draft().parameters[0].defaultValue).toBe('1.5');
    type(field, '');
    await redraw();
    expect(draft().parameters[0].defaultValue).toBe('');
    expect(field.classList).toContain('qt-input-error');
  });

  it('re-seat the default when the type changes, and drop the bounds text cannot have', async () => {
    const { draft, redraw } = await open({ parameters: { bonus: { type: 'number', default: 1, min: 0, max: 9 } } });
    choose(named('Parameter type'), 'string');
    await redraw();
    expect(draft().parameters[0]).toMatchObject({ type: 'string', defaultValue: '1', min: '', max: '' });
    expect(named<HTMLSelectElement>('Parameter type').value).toBe('string');
    choose(named('Parameter type'), 'boolean');
    await redraw();
    expect(draft().parameters[0].defaultValue).toBe(false);
  });

  it('show a default drawn from state or an object, and its fallback when the type is changed', async () => {
    const { draft, redraw } = await open({
      parameters: {
        luck: { type: 'number', default: { $state: 'party.luck', fallback: 3 } },
        edge: { type: 'number', default: { $inventory: 'sword.metadata.edge', fallback: 1 } },
      },
    });
    expect(words()).toContain('$state: party.luck → 3');
    expect(document.querySelectorAll('.qt-input-error')).toHaveLength(0);
    expect(words()).toContain('$inventory: sword.metadata.edge → 1');
    choose(allNamed('Parameter type')[0], 'integer');
    await redraw();
    expect(draft().parameters[0]).toMatchObject({ type: 'integer', defaultValue: '3' });
  });
});

describe('the roll', () => {
  it('says what a range will do, and takes a parameter in place of a number', async () => {
    const { draft, redraw } = await open({ parameters: { bonus: { type: 'number', default: 1 }, note: { type: 'string', default: '' } }, roll: { min: 1, max: 6 } });
    expect(words()).toContain('Draws uniformly in [1, 6). Values land in [1, 6).');
    press('Toggle Max between a literal and a parameter reference');
    await redraw();
    expect(draft().rollRange.max).toEqual({ kind: 'param', name: 'bonus' });
    expect([...named<HTMLSelectElement>('Max parameter').options].map((option) => option.value)).toEqual(['bonus']);
    expect(words()).toContain('Draws uniformly in [1, “bonus”).');
  });

  it('reads dice as they are typed, and says what is wrong with them', async () => {
    const { redraw } = await open();
    press('Dice');
    await redraw();
    type(named('Dice notation'), '3d6+2');
    await redraw();
    expect(words()).toContain('3 dice, 6 sides, +2 — totals 5–20');
    type(named('Dice notation'), '3d');
    await redraw();
    expect(words()).toContain('Dice notation like “3d6+2” or “1d20” (2–');
  });

  it('may be the dice an object names', async () => {
    const { draft, redraw } = await open();
    press('From an object');
    await redraw();
    type(named('Object and metadata key'), 'sword.metadata.damage');
    type(named('Fallback dice'), '1d4');
    await redraw();
    expect(draft().rollInventory).toEqual({ path: 'sword.metadata.damage', fallback: '1d4' });
  });
});

describe('the oracle', () => {
  it('is off until asked for, and warns when the whole instance is searched', async () => {
    const { draft, redraw } = await open();
    expect(words()).toContain('the answer becomes {{llm}} in messages');
    named('Consult an LLM').click();
    await redraw();
    expect(words()).toContain('Quick, cheap, and none the wiser.');
    expect(words()).not.toContain('Warning:');
    press('The whole instance');
    await redraw();
    expect(draft().llmResearch).toBe('instance');
    expect(words(document.querySelector('[role="note"]')!)).toMatch(/^Warning: the answer may draw on anything in this instance/);
    expect(words()).toContain('may take some minutes about it.');
    type(named('Answer cap'), '1.5');
    await redraw();
    expect(named('Answer cap').value).toBe('1.5');
    expect(named('Answer cap').classList).toContain('qt-input-error');
  });
});
