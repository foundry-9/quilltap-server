import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { DisguiseContainer } from '@/lib/disguises/container';
import { DisguiseRequestError } from '@/lib/disguises/request';
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types';

import { byText, clearBody, mount, pressKey, pressMouse, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { DisguiseEditor } from './disguise-editor';
import { AT, ORLOV, PROJECT, disguise, disguisesFetch } from './disguise-fixtures';


const COUNT = disguise('d1', { ...ORLOV, outfit: [], origin: PROJECT });
const WARDROBES = {
  'GET /api/v1/projects/p1/wardrobe': { wardrobeItems: [{ id: 'w-tails', title: 'White tie and tails', archivedAt: null }] },
  'GET /api/v1/wardrobe': {
    wardrobeItems: [
      { id: 'w-monocle', title: 'Monocle', archivedAt: null },
      { id: 'w-old', title: 'Moth-eaten cape', archivedAt: AT },
    ],
  },
};
const LETTERS = [
  { id: 'l1', fromName: 'Lady Agatha', sentAt: AT, body: 'My dear Count, the tiara is missing.' },
  { id: 'l2', fromName: 'Hobson', sentAt: AT, body: 'Sir, the motor is at the door.' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguiseEditor],
  template: `
    @if (open()) {
      <qt-disguise-editor
        [container]="container"
        containerLabel="Ashfall"
        [disguise]="disguise()"
        initialFolder="Nobility"
        [mutations]="mutations"
        (closed)="calls.push('closed')"
        (saved)="calls.push('saved')"
      />
    }
  `,
})
class Host {
  readonly open = signal(false);
  readonly container: DisguiseContainer = { scope: 'project', id: 'p1' };
  readonly disguise = signal<DisguiseWithOrigin | null>(null);
  readonly mutations = {
    create: vi.fn(async (..._args: unknown[]) => COUNT),
    update: vi.fn(async (..._args: unknown[]) => COUNT),
  };
  readonly calls: string[] = [];
}

const toasts = { success: vi.fn(), error: vi.fn() };
const dialogs = { confirm: vi.fn(async (_options: unknown) => true) };
let server: ReturnType<typeof disguisesFetch>;
let fixture: ComponentFixture<Host>;
let host: Host;

async function show(existing: DisguiseWithOrigin | null = null, answers: Record<string, unknown> = {}) {
  server = disguisesFetch({ ...WARDROBES, ...answers });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
  ]);
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  host.disguise.set(existing);
  host.open.set(true);
  await settle(fixture);
}

const labelled = <T extends HTMLElement = HTMLInputElement>(label: string): T => {
  const found = [...document.querySelectorAll('label')].find((l) => l.textContent!.trim() === label)!;
  return document.getElementById(found.htmlFor) as unknown as T;
};
const named = <T extends HTMLElement = HTMLInputElement>(name: string): T => document.querySelector<T>(`[aria-label="${name}"]`)!;
async function type(target: HTMLInputElement | HTMLTextAreaElement, value: string) {
  target.value = value;
  target.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
}
const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const save = () => click(document.querySelector<HTMLElement>('.qt-dialog-footer .qt-button-primary')!);
const alert = () => document.querySelector('[role="alert"]')?.textContent?.trim();
const section = () => document.querySelector<HTMLElement>('[data-testid="disguise-held-mail"]');
const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim();

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a new disguise', () => {
  it('saves every outward field it was given', async () => {
    await show();
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('New disguise');
    expect(text(document.querySelector('.qt-dialog-body p'))).toBe(
      'Will hang in Ashfall. Whoever wears it shows the room only what is written here — a field left empty is empty for everyone, and nothing of the wearer shows through.',
    );
    await type(labelled('Name'), 'Count Orlov');
    await type(labelled('Aliases'), 'the Count');
    pressKey('Enter', labelled('Aliases'));
    await type(labelled('Age'), '54');
    await type(labelled('Identity (Optional)'), 'A Russian count in exile.');
    await type(labelled('Short'), 'grey beard, sable coat');
    const body = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(body).toHaveLength(1);
    await click(body[0]);
    await type(named("Or type a piece's title"), 'Astrakhan hat');
    await click(byText('Add'));
    await type(labelled('Notes for the wearer (Optional)'), 'You roll your Rs.');
    await save();
    expect(host.mutations.create).toHaveBeenCalledWith(host.container, {
      name: 'Count Orlov',
      aliases: ['the Count'],
      pronouns: null,
      age: 54,
      identity: 'A Russian count in exile.',
      description: null,
      physicalDescription: null,
      physicalPrompts: { short: 'grey beard, sable coat' },
      humanoid: false,
      outfit: ['Astrakhan hat'],
      wearerNotes: 'You roll your Rs.',
      folder: 'Nobility',
      metadata: {},
    });
    expect(toasts.success).toHaveBeenCalledWith('"Count Orlov" is stitched and hung');
    expect(host.calls).toEqual(['saved']);
  });

  it('reads its hints as React words them', async () => {
    await show();
    expect(document.body.textContent).toContain(
      'Other names the disguise answers to — “the Count”, “Orlov”. Press Enter or a comma after each; Backspace in an empty field takes the last one off. Up to 20.',
    );
    expect(text(document.querySelector('qt-disguise-outfit-field p'))).toContain(
      'Each is looked for in the wearer’s own reach when the disguise is put on; one that cannot be found is quietly left on the hanger.',
    );
    expect(document.body.textContent).toContain('0 / 350 characters');
  });

  it('closes at once while untouched, and asks once there are words to lose', async () => {
    dialogs.confirm.mockResolvedValueOnce(false);
    await show();
    const shown = document.querySelector<HTMLElement>('[role="dialog"]')!;
    pressKey('Escape', shown);
    expect(host.calls).toEqual(['closed']);
    await type(labelled('Name'), 'Count Orlov');
    pressMouse(shown.closest('.qt-dialog-overlay')!);
    pressKey('Escape', shown);
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Discard changes' })));
    expect(host.calls).toEqual(['closed']);
  });

  it('needs a name, and a whole number for an age', async () => {
    await show();
    await save();
    expect(alert()).toBe('Every disguise needs a name to answer to.');
    await type(labelled('Name'), 'Count Orlov');
    expect(alert()).toBeUndefined();
    await type(labelled('Age'), 'ageless');
    await save();
    expect(alert()).toBe('An age is a whole number of years, or nothing at all.');
    await type(labelled('Age'), '');
    expect(alert()).toBeUndefined();
    expect(host.mutations.create).not.toHaveBeenCalled();
  });

  it('shows a taken name under the name, and any other refusal as a message', async () => {
    await show();
    host.mutations.create.mockRejectedValueOnce(new DisguiseRequestError('taken', 409, 'NAME_TAKEN', { name: 'Count Orlov' }));
    await type(labelled('Name'), 'Count Orlov');
    await save();
    expect(alert()).toBe('A disguise called "Count Orlov" already hangs on this shelf. Choose another name for the newcomer.');
    expect(labelled('Name').getAttribute('aria-invalid')).toBe('true');
    expect(host.calls).toEqual([]);

    host.mutations.create.mockRejectedValueOnce(new DisguiseRequestError('The wardrobe is locked', 500, null, {}));
    await save();
    expect(toasts.error).toHaveBeenCalledWith('The wardrobe is locked');
  });

  it('has no portraits, letters or archive switch', async () => {
    await show();
    expect(section()).toBeNull();
    expect(document.body.textContent).not.toContain('Pictures');
    expect(document.body.textContent).not.toContain('Archived');
  });
});

describe('the outfit', () => {
  it('offers the shelf’s wardrobe and General’s, live pieces only, and keeps a pick by id', async () => {
    await show();
    const picker = named<HTMLSelectElement>('Add a piece from the wardrobe');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect([...picker.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['This shelf', 'Quilltap General']);
    });
    expect([...picker.options].map((option) => option.textContent)).toEqual([
      'Add from the wardrobe…',
      'White tie and tails',
      'Monocle',
    ]);
    picker.value = 'w-monocle';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(picker.value).toBe('');
    expect([...picker.options].find((option) => option.value === 'w-monocle')!.disabled).toBe(true);
    expect(named('Remove Monocle from the outfit')).toBeTruthy();
    await type(labelled('Name'), 'Count Orlov');
    await save();
    expect(host.mutations.create.mock.calls[0][1]).toMatchObject({ outfit: ['w-monocle'] });
  });

  it('takes a typed title on Enter, once, and gives a piece up', async () => {
    await show(disguise('d1', { ...ORLOV, origin: PROJECT }));
    const typed = named("Or type a piece's title");
    for (const title of ['Top hat', 'top HAT']) {
      await type(typed, title);
      pressKey('Enter', typed);
      await settle(fixture);
    }
    expect(typed.value).toBe('');
    const shown = () => [...document.querySelectorAll('qt-disguise-outfit-field li span')].map((piece) => piece.textContent);
    expect(shown()).toEqual(['Opera cloak', 'Top hat']);
    await click(named('Remove Opera cloak from the outfit'));
    expect(shown()).toEqual(['Top hat']);
  });
});

describe('an existing disguise', () => {
  it('is updated on its own shelf, keeps its pronouns, and is packed away by its switch', async () => {
    await show(COUNT);
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Edit Count Orlov');
    expect(document.body.textContent).toContain('No portrait yet. The current one is the face the disguise shows in the Salon');
    await click([...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][1]);
    await save();
    expect(host.mutations.update).toHaveBeenCalledWith(
      host.container,
      'd1',
      expect.objectContaining({ pronouns: ORLOV.pronouns, archived: true, age: 54, folder: '' }),
    );
    expect(toasts.success).toHaveBeenCalledWith('Saved');
  });

  it('sends no archive flag when the switch was left alone', async () => {
    await show(COUNT);
    await save();
    expect(host.mutations.update.mock.calls[0][2]).not.toHaveProperty('archived');
  });

  it('reads the letters waiting for it, and discards one', async () => {
    await show(COUNT, { 'GET /api/v1/projects/p1/disguises/d1?action=held-mail': { letters: LETTERS } });
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(text(section())).toContain(
        '2 letters are waiting. They go to the wearer’s own inbox when someone next puts this disguise on.',
      );
    });
    const first = section()!.querySelector<HTMLElement>('[aria-expanded]')!;
    expect(first.textContent).toMatch(/^From Lady Agatha · /);
    await click(first);
    expect(first.getAttribute('aria-expanded')).toBe('true');
    expect(section()!.textContent).toContain('the tiara is missing');

    await click(named('Discard the letter from Hobson'));
    expect(dialogs.confirm).toHaveBeenCalledWith({
      body: 'Discard the letter from Hobson? It will never reach Count Orlov, nor anyone wearing the part.',
      confirmLabel: 'Discard letter',
      tone: 'danger',
    });
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('The letter is consigned to the grate'));
    expect(server.writes()).toMatchObject([
      { url: '/api/v1/projects/p1/disguises/d1?action=discard-held-mail', method: 'POST', body: { ids: ['l2'] } },
    ]);
  });

  it('discards every letter only when that is confirmed, and says when none wait', async () => {
    await show(COUNT, { 'GET /api/v1/projects/p1/disguises/d1?action=held-mail': { letters: LETTERS } });
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(byText('Discard all')).toBeTruthy();
    });
    dialogs.confirm.mockResolvedValueOnce(false);
    await click(byText('Discard all'));
    expect(server.writes()).toEqual([]);
    await click(byText('Discard all'));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('The post-bag is emptied into the grate'));
    expect(server.writes()[0].body).toEqual({ ids: 'all' });
  });

  it('says so when no letter waits', async () => {
    await show(COUNT);
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(text(section())).toContain(
        'No letters are waiting. Post addressed to Count Orlov while nobody wears the part is kept here until someone does.',
      );
    });
  });
});
