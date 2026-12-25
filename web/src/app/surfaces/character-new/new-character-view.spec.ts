import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { WorkspaceService } from '../../workspace/workspace.service';
import { button, dialog, field, text, type } from '../aurora/spec-harness';
import { choose, editor } from '../character/spec-harness';
import { NewCharacterView } from './new-character-view';
import { answerConfirmations, show, streamed, tick } from './spec-harness';
import { AiWizardModal } from './wizard/ai-wizard-modal';

const CREATE = 'POST /api/v1/characters';
const MADE = { [CREATE]: jsonResponse({ character: { id: 'n1' } }, 201) };

async function open(routes: object = {}) {
  const bed = await show(NewCharacterView, { routes: routes as never });
  const workspace = TestBed.inject(WorkspaceService);
  const closeTab = vi.spyOn(workspace, 'closeTab').mockImplementation(() => undefined);
  const openTab = vi.spyOn(workspace, 'openTab').mockImplementation(() => undefined as never);
  const submit = () => document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  /** Type into a prose field as the editor reports it. */
  const write = (label: string, words: string) => {
    const view = editor(bed.fixture.debugElement, label);
    view.setMarkdown(words);
    view.changed.emit(true);
  };
  return { ...bed, closeTab, openTab, submit, write };
}

const nameField = () => document.querySelector<HTMLInputElement>('input[placeholder="What everyone calls them"]')!;

describe('NewCharacterView', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('will not make a character with no name, and says so by the field', async () => {
    const bed = await open(MADE);
    bed.submit();
    await bed.until(() => expect(text(document.body)).toContain('A character must have a name.'));
    expect(bed.asked(CREATE)).toHaveLength(0);
    type(nameField(), 'Maud');
    await bed.until(() => expect(text(document.body)).not.toContain('A character must have a name.'));
  });

  it('sends the whole character in one request, then opens its page and closes itself', async () => {
    const bed = await open(MADE);
    type(nameField(), ' Maud ');
    type(field<HTMLInputElement>('Title'), 'the rival');
    tick('Assistant').click();
    choose(field<HTMLSelectElement>('Default connection profile'), 'p1');
    bed.write('Identity', 'The ferry keeper.');
    bed.write('System Prompt', 'You are Maud.');
    bed.write('Scenario', 'Fog on the quay.');
    await new Promise((resolve) => setTimeout(resolve, 40));
    bed.submit();
    await bed.until(() => expect(bed.openTab).toHaveBeenCalled());
    expect(bed.asked(CREATE).map(({ body }) => body)).toEqual([
      {
        name: 'Maud',
        title: 'the rival',
        identity: 'The ferry keeper.',
        description: '',
        manifesto: '',
        personality: '',
        firstMessage: '',
        exampleDialogues: '',
        defaultConnectionProfileId: 'p1',
        systemPrompts: [{ name: 'Default', content: 'You are Maud.' }],
        scenarios: [{ title: 'Opening scene', content: 'Fog on the quay.' }],
        kind: 'assistant',
      },
    ]);
    expect(bed.closeTab).toHaveBeenCalledWith('tab-aurora');
    expect(bed.openTab.mock.calls[0].slice(0, 2)).toEqual(['character', expect.objectContaining({ characterId: 'n1' })]);
  });

  it('keeps everything typed when the server refuses', async () => {
    const bed = await open({ [CREATE]: () => jsonResponse({ error: 'That name is taken.' }, 409) });
    type(nameField(), 'Maud');
    bed.submit();
    await bed.until(() => expect(text(document.querySelector('.qt-alert-error'))).toBe('That name is taken.'));
    expect(nameField().value).toBe('Maud');
    expect(button('Create Character').disabled).toBe(false);
    expect(bed.closeTab).not.toHaveBeenCalled();
  });

  it('puts the wizard’s work in the form, and what the form has no place for on the character once it is made', async () => {
    const bed = await open({
      ...MADE,
      'POST /api/v1/characters/n1/scenarios': ({ body }: { body: object }) => ({ scenario: { id: 's', ...body } }),
      'PUT /api/v1/characters/n1': { character: {} },
      'POST /api/v1/characters/n1/wardrobe': { wardrobeItem: { id: 'w1' } },
    });
    button('AI Wizard').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    const wizard = bed.fixture.debugElement.query(By.directive(AiWizardModal)).componentInstance as AiWizardModal;
    wizard.applied.emit({
      name: 'Maud',
      identity: 'The ferry keeper.',
      systemPrompt: 'You are Maud.',
      properties: { pronouns: { subject: 'she', object: 'her', possessive: 'her' }, aliases: ['Mags'] },
      scenarios: [{ title: 'Low tide', content: 'Mud.' }],
      wardrobeItems: [{ title: 'Oilskin', description: '', types: ['top'] }],
    });
    // A second run adds to the first.
    wizard.applied.emit({ scenarios: [{ title: 'High tide', content: 'Foam.' }], properties: { pronouns: null, aliases: ['mags', 'Keeper'] } });
    wizard.closed.emit();
    await bed.until(() => expect(nameField().value).toBe('Maud'));
    expect(editor(bed.fixture.debugElement, 'Identity').getMarkdown()).toBe('The ferry keeper.');
    bed.submit();
    await bed.until(() => expect(bed.openTab).toHaveBeenCalled());
    expect(bed.asked(CREATE)[0].body).toMatchObject({
      aliases: ['Mags', 'Keeper'],
      pronouns: { subject: 'she', object: 'her', possessive: 'her' },
      systemPrompts: [{ name: 'Default', content: 'You are Maud.' }],
    });
    expect(bed.asked('POST /api/v1/characters/n1/scenarios').map(({ body }) => body)).toEqual([
      { title: 'Low tide', content: 'Mud.' },
      { title: 'High tide', content: 'Foam.' },
    ]);
    expect(bed.toasts()).toEqual(['1 wardrobe item created']);
  });

  it('asks before its tab closes on anything typed, and not on nothing (#811)', async () => {
    const guards = vi.spyOn(WorkspaceService.prototype, 'registerCloseGuard');
    const bed = await open();
    const [tab, guard] = guards.mock.calls.at(-1)!;
    expect(tab).toBe('tab-aurora');
    const asked = answerConfirmations(false);
    expect(await guard()).toBe(true);
    expect(asked).not.toHaveBeenCalled();

    bed.write('Identity', 'The ferry keeper.');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await guard()).toBe(false);
    asked.mockResolvedValue(true);
    expect(await guard()).toBe(true);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('says how much of the wardrobe did not save (#811)', async () => {
    const bed = await open({ ...MADE, 'POST /api/v1/characters/n1/wardrobe': () => jsonResponse({ error: 'The press is full.' }, 500) });
    button('AI Wizard').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    const wizard = bed.fixture.debugElement.query(By.directive(AiWizardModal)).componentInstance as AiWizardModal;
    wizard.applied.emit({ name: 'Maud', wardrobeItems: [{ title: 'Oilskin', description: '', types: ['top'] }] });
    wizard.closed.emit();
    await bed.until(() => expect(nameField().value).toBe('Maud'));
    bed.submit();
    await bed.until(() => expect(bed.openTab).toHaveBeenCalled());
    expect(bed.toasts()).toEqual(['Character created, but 1 wardrobe item could not be saved.']);
  });

  it('asks before a template takes the place of a prompt already written', async () => {
    const bed = await open({
      'GET /api/v1/prompt-templates': { templates: [{ id: 't1', name: 'Plain speaker', content: 'You speak plainly.', isBuiltIn: true }] },
    });
    bed.write('System Prompt', 'You are Maud.');
    await new Promise((resolve) => setTimeout(resolve, 40));
    button('Import Template').click();
    await bed.until(() => button('Plain speaker'));
    const asked = answerConfirmations(false);
    button('Plain speaker').click();
    await bed.until(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(editor(bed.fixture.debugElement, 'System Prompt').getMarkdown()).toBe('You are Maud.');
    asked.mockResolvedValue(true);
    button('Plain speaker').click();
    await bed.until(() => expect(editor(bed.fixture.debugElement, 'System Prompt').getMarkdown()).toBe('You speak plainly.'));
    expect(dialog()).toBeNull();
  });

  it('offers the wizard what is typed so far', async () => {
    const bed = await open({ 'POST /api/v1/characters?action=ai-wizard-stream': streamed({ type: 'done', fullContent: {} }) });
    type(nameField(), 'Maud');
    button('AI Wizard').click();
    await bed.until(() => expect(dialog()?.querySelector('select')).toBeTruthy());
    button('Next').click();
    await bed.until(() => button('Back'));
    button('Next').click();
    await bed.until(() => expect(tick('Name', dialog()!).disabled).toBe(true));
  });

  it('reads as written, entities and all', async () => {
    await open();
    const words = text(document.body);
    expect(words).toContain('Saved as their first named system prompt, “Default”. More can be added on their page.');
    expect(words).toContain('Saved as their first scenario, “Opening scene”. Rename it, or add others, on their page.');
  });
});
