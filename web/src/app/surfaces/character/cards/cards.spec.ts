/** The page's cards that write through routes of their own: physical description, metadata, scenarios. */

import { expectDiscardQuestion } from '../../../testing/discard-question';
import { clearBody, pressMouse, settle } from '../../../testing/dom';
import { button, buttons, dialog, field, text, type } from '../../aurora/spec-harness';
import { DETAIL, card, editor, openPage, puts, refusal, server, writes } from '../spec-harness';

const press = async (bed: Awaited<ReturnType<typeof openPage>>, target: HTMLElement) => {
  target.click();
  await settle(bed.fixture);
};
const pressBackdrop = () => pressMouse(document.querySelector('.qt-dialog-overlay')!);

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('qt-physical-description-card', () => {
  const show = (state = server()) => openPage(state.routes, { initialSection: 'appearance' });

  it('draws each counter after its own editor, before the next field', async () => {
    const bed = await show(server({ physicalDescription: { id: 'd1', name: 'x', shortPrompt: 'Tall.' } } as never));
    const marks = [...card('Physical description').querySelectorAll('[role="group"], .qt-text-xs')]
      .map((one) => one.getAttribute('aria-label') ?? text(one))
      .filter((words) => /^\d+\/\d+$|Prompt|Head|Full/.test(words));
    expect(marks.slice(0, 4)).toEqual(['Head & Shoulders', expect.stringMatching(/^0\/\d+$/), 'Short Prompt', '5/350']);
    expect(marks.at(-1)).toBe('Full Description');
    expect(editor(bed.fixture.debugElement, 'Short Prompt').getMarkdown()).toBe('Tall.');
  });

  it('says the group’s note as a paragraph, not a label with no control (#650)', async () => {
    await show();
    const about = [...card('Physical description').querySelectorAll('p')].find((one) => text(one).startsWith('Physical Description'));
    expect(about).toBeTruthy();
    expect(about!.closest('label')).toBeNull();
  });

  it('the Humanoid tick sends the whole record, laid over the stored one', async () => {
    const bed = await show(server({ physicalDescription: { id: 'd1', name: 'x', shortPrompt: 'A lattice.' } } as never));
    field<HTMLInputElement>('Humanoid').click();
    await bed.until(() => expect(puts(bed)).toHaveLength(1));
    expect((puts(bed)[0] as { physicalDescription: object }).physicalDescription).toMatchObject({ humanoid: false, shortPrompt: 'A lattice.' });
    await bed.until(() => expect(text(card('Physical description'))).toContain('Not used for a non-humanoid character'));
  });

  it('Clear asks first, then removes it', async () => {
    const bed = await show(server({ physicalDescription: { id: 'd1', name: 'x', shortPrompt: 'Tall.' } } as never));
    await press(bed, button('Clear', card('Physical description')));
    expect(puts(bed)).toEqual([]);
    button('Delete description').click();
    await bed.until(() => expect(puts(bed)).toEqual([{ physicalDescription: null }]));
    await bed.until(() => expect(bed.toasts()).toEqual(['Physical description cleared']));
    await bed.until(() => expect(editor(bed.fixture.debugElement, 'Short Prompt').getMarkdown()).toBe(''));
  });
});

describe('qt-character-metadata-card', () => {
  const PATCH = `PUT ${DETAIL}?action=patch-metadata`;
  const draft = () => field<HTMLTextAreaElement>('Keys (a JSON object)');
  const show = async (routes = {}) => {
    const state = server({ metadata: { house: 'Marl', progressions: { cannon: {} } } } as never, { [PATCH]: {}, ...routes });
    const bed = await openPage(state.routes);
    // A tool wrote a key after the page was read.
    state.rewrite({ metadata: { house: 'Marl', rank: 2, progressions: { cannon: {} } } } as never);
    button('Edit metadata.json…').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    return bed;
  };

  it('opens on the file as it is now, without the reserved key, and sends a patch by key', async () => {
    const bed = await show();
    expect(JSON.parse(draft().value)).toEqual({ house: 'Marl', rank: 2 });
    type(draft(), '{"house":"Fen"}');
    await settle(bed.fixture);
    button('Save', dialog()!).click();
    await bed.until(() => expect(bed.toasts()).toEqual(['metadata.json saved.']));
    expect(writes(bed)).toEqual([{ asked: PATCH, body: { set: { house: 'Fen' }, unset: ['rank'] } }]);
    expect(dialog()).toBeNull();
  });

  it.each([
    ['Escape', undefined],
    ['its X', () => button('Close', dialog()!).click()],
  ])('%s asks before edited JSON is thrown away', async (_way, close) => {
    const bed = await show();
    type(draft(), '{"house":"Fen"}');
    await settle(bed.fixture);
    await expectDiscardQuestion(close);
    expect(draft().value).toBe('{"house":"Fen"}');
  });

  it('keeps the dialog open on a draft that is no object, and on a refusal', async () => {
    const bed = await show({ [PATCH]: refusal('The sheet is torn') });
    type(draft(), '[1]');
    await settle(bed.fixture);
    await press(bed, button('Save', dialog()!));
    expect(draft().getAttribute('aria-invalid')).toBe('true');
    expect(writes(bed)).toEqual([]);
    type(draft(), '{}');
    await settle(bed.fixture);
    expect(draft().hasAttribute('aria-invalid')).toBe(false);
    button('Save', dialog()!).click();
    await bed.until(() => expect(bed.toasts()).toEqual(['The sheet is torn']));
    expect(text(dialog())).toContain('The sheet is torn');
  });
});

describe('qt-character-scenarios-card', () => {
  const TRAIN = { id: 'sc1', title: 'The Midnight Train', content: 'Snow on the line.' };
  const URL = `${DETAIL}/scenarios`;
  const show = async (scenarios: object[] = [TRAIN], routes = {}) => {
    const state = server({ scenarios } as never, routes);
    const bed = await openPage(state.routes, { initialSection: 'prompts' });
    return { bed, state };
  };

  it('adds one through its own route', async () => {
    const { bed } = await show([], { [`POST ${URL}`]: { scenario: TRAIN } });
    expect(text(card('Scenarios'))).toContain('No scenarios yet. Written as:');
    await press(bed, button('+ Add Scenario'));
    expect(button('Save', dialog()!).disabled).toBe(true);
    type(field('Title', dialog()!), ' The Midnight Train ');
    editor(bed.fixture.debugElement, 'Scenario content').prependText('Snow on the line.');
    await bed.until(() => expect(button('Save', dialog()!).disabled).toBe(false));
    button('Save', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    const [{ asked, body }] = writes(bed);
    expect(asked).toBe(`POST ${URL}`);
    expect(body).toEqual({ title: 'The Midnight Train', content: expect.stringContaining('Snow on the line.') });
  });

  it('typed work survives a press on the backdrop (#516); an untouched dialog closes', async () => {
    const { bed } = await show();
    await press(bed, button('Edit scenario The Midnight Train'));
    expect(text(dialog())).toContain('Edit scenario: The Midnight Train');
    pressBackdrop();
    await bed.until(() => expect(dialog()).toBeNull());
    await press(bed, button('Edit scenario The Midnight Train'));
    type(field('Title', dialog()!), 'The Late Train');
    await settle(bed.fixture);
    pressBackdrop();
    await settle(bed.fixture);
    expect(field<HTMLInputElement>('Title', dialog()!).value).toBe('The Late Train');
  });

  it('the star is the default, and clears it', async () => {
    const { bed } = await show();
    button('Use The Midnight Train by default').click();
    await bed.until(() => expect(puts(bed)).toEqual([{ defaultScenarioId: 'sc1' }]));
    await bed.until(() => button('Stop using The Midnight Train by default').click());
    await bed.until(() => expect(puts(bed)[1]).toEqual({ defaultScenarioId: null }));
  });

  it('archives, and deletes after asking', async () => {
    const one = `${URL}?scenarioId=sc1`;
    const { bed } = await show([TRAIN], { [`PUT ${one}`]: {}, [`DELETE ${one}`]: {} });
    button('Archive', card('Scenarios')).click();
    await bed.until(() => expect(writes(bed)).toEqual([{ asked: `PUT ${one}`, body: { archived: true } }]));
    await press(bed, button('Delete scenario The Midnight Train'));
    expect(writes(bed)).toHaveLength(1);
    buttons('Delete scenario')[0].click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Scenario deleted']));
    expect(writes(bed)[1].asked).toBe(`DELETE ${one}`);
  });
});

describe('qt-template-tools', () => {
  const names = async (state: ReturnType<typeof server>) => {
    const bed = await openPage(state.routes);
    const titles = () => [...card('Dossier').querySelectorAll('button[title^="Replace"]')].map((one) => one.getAttribute('title'));
    return { bed, titles };
  };

  it('counts the name written out and turns it into {{char}}', async () => {
    const state = server({ description: 'Ada rows. Ada sings.', identity: 'Ada of the ferry.' });
    const { bed, titles } = await names(state);
    expect(titles()).toEqual(['Replace 3 occurrences of "Ada" with {{char}}']);
    document.querySelector<HTMLElement>('button[title^="Replace 3"]')!.click();
    await bed.until(() => expect(state.character().description).toBe('{{char}} rows. {{char}} sings.'));
    expect(state.character().identity).toBe('{{char}} of the ferry.');
    await bed.until(() => expect(titles()).toEqual(['Replace 3 occurrences of {{char}} with "Ada"']));
    await bed.until(() => expect(editor(bed.fixture.debugElement, 'Identity').getMarkdown()).toBe('{{char}} of the ferry.'));
  });

  it('asks whose name takes {{user}}’s place', async () => {
    const state = server({ description: 'Ada rows with {{user}}.', personality: '{{user}} is a friend.' }, {
      'GET /api/v1/characters?controlledBy=user': { characters: [{ id: 'c1', name: 'Ada' }, { id: 'c7', name: 'Ottoline', title: 'The rower' }] },
    });
    const { bed, titles } = await names(state);
    const reverse = 'Replace 2 occurrences of {{user}} with the name of a character you play';
    await bed.until(() => expect(titles()).toContain(reverse));
    document.querySelector<HTMLElement>(`button[title="${reverse}"]`)!.click();
    await settle(bed.fixture);
    expect(text(dialog())).toContain("Choose which character you play should lend their name to every {{user}} token in this character's prompts.");
    // Not the character itself.
    expect([...dialog()!.querySelectorAll('option')].map(text)).toEqual(['Ottoline - The rower']);
    button('Replace {{user}}', dialog()!).click();
    await bed.until(() => expect(state.character().personality).toBe('Ottoline is a friend.'));
    expect(state.character().description).toBe('Ada rows with Ottoline.');
  });
});
