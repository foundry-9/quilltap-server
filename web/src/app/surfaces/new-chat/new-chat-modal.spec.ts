import { TestBed } from '@angular/core/testing';

import type { NewChatOptions } from '@/lib/ui/new-chat/new-chat-form';
import type { Character } from '@/lib/ui/new-chat/types';

import { clearBody, mount, nextFrame, pressKey, settle } from '../../testing/dom';
import { ToastService } from '../../ui/toast.service';
import { NewChatModal } from './new-chat-modal';
import { NewChatStore } from './new-chat-store';
import { MINA, MOOR, ODILE, TOBIAS, WREN, defaultsFor, newChatBed, type FakeServer } from './testing';

const MORE_OPTIONS_KEY = 'quilltap:new-chat:more-options-open';

const PROMPTED: Character = {
  ...ODILE,
  systemPrompts: [
    { id: 'sp-1', name: 'Plain', isDefault: true },
    { id: 'sp-2', name: 'Florid', isDefault: false },
  ],
};

async function openDialog(options: NewChatOptions = {}, server: Partial<FakeServer> = {}, characterName = '') {
  const bed = newChatBed(options, server, { characterName });
  const { fixture } = mount(NewChatModal);
  const refresh = () => settle(fixture);
  await vi.waitFor(async () => {
    await refresh();
    expect(document.querySelector('.new-chat-form')).not.toBeNull();
  });
  await refresh();
  const store = fixture.debugElement.injector.get(NewChatStore);
  return { ...bed, refresh, store };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const testId = (id: string) => dialog().querySelector<HTMLElement>(`[data-testid="${id}"]`);
const button = (name: string) => {
  const found = [...dialog().querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
  if (!found) throw new Error(`No button "${name}"`);
  return found;
};
const labelled = <T extends HTMLElement>(label: string): T => {
  const found = [...dialog().querySelectorAll('label')].find((l) => l.textContent?.trim().startsWith(label));
  const control = found?.control;
  if (!control) throw new Error(`No control labelled "${label}"`);
  return control as unknown as T;
};
const row = (name: string) =>
  [...dialog().querySelectorAll<HTMLButtonElement>('.new-chat-character-picker button')].find((b) =>
    b.querySelector('.qt-text-primary')?.textContent === name,
  )!;
const choose = (select: HTMLSelectElement, value: string) => {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
};

beforeEach(() => localStorage.removeItem(MORE_OPTIONS_KEY));
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the dialog', () => {
  it('opens on the picker with nobody chosen, says why it cannot start, and starts once it can', async () => {
    const { refresh, close, created } = await openDialog();
    expect(dialog().getAttribute('aria-labelledby')).toBe(dialog().querySelector('h2.qt-dialog-title')?.id);
    expect(dialog().querySelector('h2.qt-dialog-title')?.textContent).toBe('Start Chat');
    expect(testId('new-chat-blocker')?.textContent).toBe('Choose the characters for this chat.');
    expect(testId('new-chat-blocker')?.getAttribute('role')).toBe('status');
    expect(button('Start Chat').disabled).toBe(true);
    expect(button('Start Chat').getAttribute('aria-describedby')).toBe('new-chat-blocker');

    row(ODILE.name).click();
    await refresh();
    // The only persona joins, ticked.
    expect(dialog().querySelector('h2.qt-dialog-title')?.textContent).toBe('Start Chat (2 characters)');
    expect(testId('new-chat-blocker')).toBeNull();

    button('Start Chat').click();
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    expect((created()['participants'] as unknown[]).length).toBe(2);
  });

  it('keeps the picker folded for one character while someone is there to play, and names them', async () => {
    const { refresh } = await openDialog({ initialCharacterId: ODILE.id }, {}, ODILE.name);
    expect(dialog().querySelector('.new-chat-character-picker')).toBeNull();
    expect(testId('new-chat-chatting-as')?.textContent).toContain('Chatting as Wren Ashdown');
    expect(labelled<HTMLSelectElement>('Connection Profile *').selectedOptions[0]?.textContent).toBe('Lamplight (lamp-1)');

    button('Change').click();
    await refresh();
    expect(dialog().querySelector('.new-chat-character-picker')).not.toBeNull();
    expect(button('− Hide character picker')).toBeTruthy();
  });

  it('opens the picker when the seed left nobody to play', async () => {
    await openDialog({ initialCharacterId: ODILE.id }, { characters: [ODILE, WREN, MINA] }, ODILE.name);
    expect(dialog().querySelector('.new-chat-character-picker')).not.toBeNull();
    expect(dialog().querySelector('h2.qt-dialog-title')?.textContent).toBe(`Start Chat with ${ODILE.name}`);
    expect(testId('new-chat-blocker')?.textContent).toBe('Choose at least one character to chat as.');
  });

  it('is a continuation’s, with its own project picker', async () => {
    const { created, refresh } = await openDialog(
      { continuationFromChatId: 'old', initialSelectedCharacterIds: [ODILE.id], initialUserCharacterIds: [WREN.id] },
      { projects: [{ id: 'p1', name: 'The Lighthouse' }] },
    );
    expect(dialog().querySelector('h2.qt-dialog-title')?.textContent).toBe('Continue Conversation Elsewhere');
    expect(dialog().querySelector('#new-chat-project-select')).toBeNull();
    choose(labelled<HTMLSelectElement>('Project'), 'p1');
    await refresh();
    expect(dialog().textContent).toContain('In project');
    button('Continue').click();
    await vi.waitFor(() => expect(created()).toMatchObject({ projectId: 'p1', continuationFromChatId: 'old' }));
  });

  it('closes on Escape with nothing typed', async () => {
    const { close } = await openDialog();
    pressKey('Escape', document.body);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('the picker and the mode card', () => {
  it('lists the roster, finds by name or title, and marks who is chosen', async () => {
    const { refresh } = await openDialog();
    const search = dialog().querySelector<HTMLInputElement>('input[aria-label="Search characters"]')!;
    search.value = 'pilot';
    search.dispatchEvent(new Event('input'));
    await refresh();
    expect(row(ODILE.name)).toBeTruthy();
    expect(row(TOBIAS.name)).toBeUndefined();
    search.value = 'nobody at all';
    search.dispatchEvent(new Event('input'));
    await refresh();
    expect(dialog().textContent).toContain('No characters match your search');
  });

  it('plays the seats that are ticked and gives the rest a profile', async () => {
    const { refresh } = await openDialog();
    expect(testId('new-chat-mode-empty-cast')?.textContent?.trim()).toBe(
      'Choose your company above, then tick whoever you intend to play.',
    );
    row(ODILE.name).click();
    row(TOBIAS.name).click();
    await refresh();
    const group = dialog().querySelector('[role="group"][aria-label="Characters you play"]')!;
    const ticks = [...group.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    // The instance's only persona joins on her own, ticked.
    expect(ticks.map((t) => t.checked)).toEqual([false, false, true]);
    ticks[1]!.click();
    ticks[2]!.click();
    await refresh();
    expect(testId('new-chat-played-seat')?.textContent).toBe('You play this character.');
    expect(ticks.map((t) => t.checked)).toEqual([false, true, false]);
    expect(dialog().textContent).toContain('Selected Characters (3)');
    expect(testId('new-chat-blocker')).toBeNull();

    dialog().querySelector<HTMLButtonElement>('button[title="Remove character"]')!.click();
    await refresh();
    expect(dialog().textContent).toContain('Selected Characters (2)');
  });

  it('turns the form into a room’s, with the fold held open', async () => {
    const { refresh } = await openDialog();
    dialog().querySelector<HTMLInputElement>('input[type="radio"][value="autonomous"]')!.click();
    await refresh();
    expect(dialog().querySelector('h2.qt-dialog-title')?.textContent).toBe('New Autonomous Room');
    expect(dialog().querySelector('[aria-label="Characters you play"]')).toBeNull();
    expect(button('More options').getAttribute('aria-expanded')).toBe('true');
    expect(button('More options').disabled).toBe(true);
    expect(dialog().querySelector('#autonomous-cron')).not.toBeNull();
    // The remembered choice is the operator's, not the room's.
    expect(localStorage.getItem(MORE_OPTIONS_KEY)).not.toBe('true');

    row(ODILE.name).click();
    await refresh();
    expect(testId('new-chat-blocker')?.textContent).toBe('An autonomous room needs at least two characters.');
    row(WREN.name).click();
    await refresh();
    expect(button('Create Autonomous Room').disabled).toBe(false);
  });
});

describe('a room’s figure that cannot be read', () => {
  const REASON = 'Pray mend what cannot be read first: Spend cap.';
  const cap = () => dialog().querySelector<HTMLInputElement>('#autonomous-budget-spend')!;
  const note = () => dialog().querySelector('#autonomous-budget-spend-refused');

  async function roomForTwo() {
    const bed = await openDialog({ initialAutonomous: true });
    row(ODILE.name).click();
    row(TOBIAS.name).click();
    await bed.refresh();
    const type = async (text: string) => {
      cap().value = text;
      cap().dispatchEvent(new Event('input'));
      await bed.refresh();
    };
    return { ...bed, type, create: () => button('Create Autonomous Room') };
  }

  it('keeps Create from posting until it is mended', async () => {
    const { requests, created, close, refresh, store, type, create } = await roomForTwo();
    expect(create().disabled).toBe(false);
    await type('2.50 or so');
    create().click();
    await refresh();
    expect(requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/chats')).toEqual([]);
    expect(create().disabled).toBe(true);
    expect(testId('new-chat-blocker')?.textContent).toBe(REASON);
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await store.create()).toBe(false);
    quiet.mockRestore();

    await type('2.50');
    expect(testId('new-chat-blocker')).toBeNull();
    create().click();
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    expect(created()).toMatchObject({ budgetEstimatedSpendCapUSD: 2.5 });
    expect(created()).not.toHaveProperty('typed');
  });

  it('notes it beside the field when the held button is pressed', async () => {
    const { refresh, type, create } = await roomForTwo();
    await type('lots');
    expect(note()).toBeNull();
    create().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await refresh();
    expect(note()).not.toBeNull();
  });

  it('holds nothing back in a chat, and is still there on the way back to a room', async () => {
    const { refresh, type } = await roomForTwo();
    const mode = async (value: string) => {
      dialog().querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!.click();
      await refresh();
    };
    await type('lots');
    await mode('chat-as');
    expect(testId('new-chat-blocker')?.textContent).not.toBe(REASON);
    await mode('autonomous');
    expect(cap().value).toBe('lots');
    expect(note()).not.toBeNull();
    expect(testId('new-chat-blocker')?.textContent).toBe(REASON);
  });

  it('does not count a blank', async () => {
    const { type, create } = await roomForTwo();
    await type('lots');
    await type('');
    expect(create().disabled).toBe(false);
  });
});

describe('the form', () => {
  const region = () => dialog().querySelector<HTMLElement>('#new-chat-more-options')!;

  it('folds everything but the essentials, still mounted, and remembers the fold', async () => {
    const { refresh } = await openDialog(
      { initialCharacterId: ODILE.id },
      { characters: [PROMPTED, WREN], projects: [{ id: 'p1', name: 'The Lighthouse' }] },
    );
    expect(labelled('File this chat under a project')).toBeTruthy();
    expect(button('More options').getAttribute('aria-expanded')).toBe('false');
    expect(region().hidden).toBe(true);
    expect(testId('new-chat-more-options-in-use')?.textContent?.trim()).toBe(
      'Set inside: Roleplay Template, Starting Scenario',
    );

    const text = region().textContent ?? '';
    const order = [
      'System Prompt', 'Subprompts', 'Roleplay Template', 'Image Generation Profile', 'The Concierge',
      'Starting Scenario', 'Auto-generate character avatars', 'Date and time',
    ].map((label) => text.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    button('More options').click();
    await refresh();
    expect(region().hidden).toBe(false);
    expect(testId('new-chat-more-options-in-use')).toBeNull();
    expect(localStorage.getItem(MORE_OPTIONS_KEY)).toBe('true');
  });

  it('marks the defaults, and sends a pick', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    const { refresh, created } = await openDialog({ initialCharacterId: ODILE.id }, { characters: [PROMPTED, WREN] });
    const texts = (select: HTMLSelectElement) => [...select.options].map((o) => o.textContent);
    const template = labelled<HTMLSelectElement>('Roleplay Template');
    await vi.waitFor(async () => {
      await refresh();
      expect(template.value).toBe('tpl-solo');
    });
    expect(texts(template)).toEqual(['No Template', 'Solo Style (Built-in) (default)', 'Duet Style']);
    const concierge = labelled<HTMLSelectElement>('The Concierge');
    expect(texts(concierge)).toEqual(['Moderated (default)', 'Unmoderated', 'Locked']);
    expect(texts(labelled<HTMLSelectElement>('System Prompt'))).toEqual(['Use Default', 'Plain (Default)', 'Florid']);

    expect(region().textContent).toContain('from the chat’s own sidebar.');
    choose(template, '');
    choose(concierge, 'locked');
    choose(labelled<HTMLSelectElement>('System Prompt'), 'sp-2');
    await refresh();
    button('Start Chat').click();
    await vi.waitFor(() => expect(created()).toMatchObject({ roleplayTemplateId: null, conciergeState: 'locked' }));
    expect(created()['participants']).toMatchObject([{ selectedSystemPromptId: 'sp-2' }, {}]);
  });

  it('previews the scenario that will be used, and labels the notes beneath it', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    await openDialog({ initialCharacterId: ODILE.id });
    await vi.waitFor(() => expect(region().textContent).toContain(MOOR.body));
    expect(region().textContent).toContain('Your notes here are added beneath the scenario above.');
    expect(region().querySelector('[role="textbox"]')?.getAttribute('aria-label')).toBe('Additional scenario notes');
  });

  it('offers the character’s own default while the project’s is showing', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    const study = { id: 'sc-study', title: 'Her Study', content: 'Books to the ceiling.' };
    const { refresh } = await openDialog(
      { initialCharacterId: ODILE.id, projectId: 'p1' },
      {
        characters: [{ ...ODILE, scenarios: [study], defaultScenarioId: study.id }, WREN],
        projects: [{ id: 'p1', name: 'The Lighthouse' }],
        projectScenarios: [{ ...MOOR, path: 'Scenarios/lamp.md', body: 'The lamp turns.' }],
        defaults: (ids) => ({ ...defaultsFor(ids), scenario: { kind: 'project', path: 'Scenarios/lamp.md' } }),
      },
    );
    await vi.waitFor(async () => {
      await refresh();
      expect(region().textContent).toContain('Using the project default. Character default:');
    });
    expect(region().textContent).toContain('The lamp turns.');
    button('Her Study').click();
    await refresh();
    expect(region().textContent).toContain('Books to the ceiling.');
    expect(region().textContent).not.toContain('Using the project default');
  });

  it('dresses each seat, the voiced ones first, and sends only the ones changed', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    const { created, close, refresh } = await openDialog(
      { initialCharacterId: ODILE.id },
      { defaults: (ids) => ({ ...defaultsFor(ids), outfitModes: { [ODILE.id]: 'llm_choose', [WREN.id]: 'none' } }) },
    );
    const seats = () => [...region().querySelectorAll<HTMLElement>('qt-character-outfit-section')];
    await vi.waitFor(async () => {
      await refresh();
      expect(seats().map((seat) => seat.querySelector('button')?.textContent?.trim())).toEqual([
        expect.stringMatching(/^Odile Marchbanks.*Dress Themselves$/),
        expect.stringMatching(/^Wren Ashdown.*Undressed$/),
      ]);
    });
    seats()[0]!.querySelector('button')!.click();
    await refresh();
    seats()[0]!.querySelector<HTMLInputElement>('input[value="none"]')!.click();
    await refresh();
    button('Start Chat').click();
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    expect(created()['outfitSelections']).toEqual([{ characterId: ODILE.id, mode: 'none' }]);
  });

  it('disables the Concierge while he is off duty', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    const { refresh } = await openDialog({}, { settings: { conciergeSettings: { enabled: false } } });
    await vi.waitFor(async () => {
      await refresh();
      expect(labelled<HTMLSelectElement>('The Concierge').disabled).toBe(true);
    });
  });

  it('says there is no provider yet, and has the Host set the scene once there is one', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    await openDialog({}, { profiles: [] });
    expect(dialog().textContent).toContain('No connection profiles available');
    expect(testId('new-chat-blocker')?.textContent).toBe('Add an AI provider to start a chat.');
    expect(button('Ask the Host to set the scene').disabled).toBe(true);
    clearBody();

    await openDialog();
    button('Ask the Host to set the scene').click();
    await vi.waitFor(() =>
      expect([...document.querySelectorAll('.qt-dialog-title')].map((t) => t.textContent)).toContain('The Host sets the scene'),
    );
  });

  it('sets how the chat keeps the date and time', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    const { refresh, store } = await openDialog();
    const card = () => dialog().querySelector<HTMLElement>('qt-timestamp-config-card')!;
    expect(card().querySelector('select')).toBeNull();
    [...card().querySelectorAll<HTMLInputElement>('input[type="radio"]')].at(-2)!.click();
    await refresh();
    expect(store.state().timestampConfig?.mode).toBe('EVERY_MESSAGE');
    expect(card().textContent).toContain('Timestamps will be injected with every message');
  });

  it('asks before Escape throws typed notes away, and shows a scene put in from outside', async () => {
    localStorage.setItem(MORE_OPTIONS_KEY, 'true');
    const { close, refresh, store } = await openDialog();
    store.useBuiltScene('A rainy quay at dusk.');
    await refresh();
    expect(region().querySelector('[role="textbox"]')?.textContent).toBe('A rainy quay at dusk.');

    await nextFrame();
    pressKey('Escape', document.body);
    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    expect(close).not.toHaveBeenCalled();
  });
});
