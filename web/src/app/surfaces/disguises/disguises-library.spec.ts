import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { DisguisesPanel } from './disguises-control-dialog';
import { DisguisesDialog } from './disguises-dialog';
import { ORLOV, PROJECT, disguise, disguisesFetch, refusal } from './disguise-fixtures';

// Mirrors `__tests__/unit/components/disguises/disguises-library.test.tsx`.

const COUNT = disguise('d1', { ...ORLOV, imageFileId: 'f1' });
const VOICE = disguise('d2', { name: 'The Voice in the Pipes', humanoid: false });
const FENWICK = disguise('d3', { name: 'Miss Fenwick', folder: 'Governesses' });
const LISTS = {
  'GET /api/v1/characters': { characters: [{ id: 'c1', name: 'Vivienne' }] },
  'GET /api/v1/projects': { projects: [{ id: 'p1', name: 'Ashfall' }] },
  'GET /api/v1/disguises': { disguises: [VOICE, FENWICK, COUNT] },
  'GET /api/v1/disguises?action=folders': { folders: [{ path: 'Governesses' }] },
  'GET /api/v1/projects/p1/disguises': { disguises: [disguise('d9', { name: 'Mr Smith', origin: PROJECT })] },
  'GET /api/v1/projects/p1/disguises?action=folders': { folders: [] },
};

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p>the workspace</p>` })
class Shell {}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisesPanel],
  template: `<qt-disguises-panel [container]="container" />`,
})
class PanelHost {
  readonly container = { scope: 'project' as const, id: 'p1' };
}

const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
const dialogs = { confirm: vi.fn(async (_options: { body: string }) => true), alert: vi.fn() };
let server: ReturnType<typeof disguisesFetch>;
let fixture: ComponentFixture<unknown>;

function configure(answers: Record<string, unknown> = {}) {
  server = disguisesFetch({ ...LISTS, ...answers });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
  ]);
}
const loaded = async () => {
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="disguises-folder-bar"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Loading…');
  });
  await settle(fixture);
};
async function open(context?: Parameters<DisguisesDialog['open']>[0], answers: Record<string, unknown> = {}) {
  configure(answers);
  ({ fixture } = mount(Shell));
  const dialog = TestBed.inject(DisguisesDialog);
  dialog.open(context);
  await loaded();
  return dialog;
}
const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="disguise-row"]')];
const names = () => rows().map((row) => row.querySelector('.qt-text[title]')!.getAttribute('title'));
const front = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
const titles = () => [...document.querySelectorAll('.qt-dialog-title')].map((title) => title.textContent);
async function choose(name: string, action: string) {
  await click(rows().find((row) => row.textContent!.includes(name))!.querySelector<HTMLElement>('[aria-haspopup="menu"]')!);
  await click(byText(action));
}
async function select(target: HTMLSelectElement, value: string) {
  target.value = value;
  target.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the Disguises dialog', () => {
  it('opens on General when nothing is named, by name, with each disguise’s marks, and closes', async () => {
    const dialog = await open({ chatId: 'chat1' });
    expect(titles()).toEqual(['Disguises']);
    expect(document.querySelector('select')!.value).toBe('general:');
    expect(names()).toEqual(['Count Orlov', 'The Voice in the Pipes']);
    expect(rows()[0].textContent).toContain('also the Count');
    expect(rows()[0].textContent).toContain('A Russian count in exile.');
    expect(rows()[0].textContent).not.toContain('no body to draw');
    expect(rows()[1].querySelector('.qt-badge')!.textContent).toBe('no body to draw');
    await click(byText('Done'));
    expect(dialog.isOpen()).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('opens on the shelf its opener names, afresh', async () => {
    const dialog = await open();
    dialog.open({ projectId: 'p1' });
    await settle(fixture);
    await vi.waitFor(() => expect(document.querySelector('select')!.value).toBe('project:p1'));
    await loaded();
    expect(names()).toEqual(['Mr Smith']);
  });

  it('does not close under the editor or the copy dialog', async () => {
    const dialog = await open();
    for (const [button, title] of [
      ['+ New Disguise', 'New disguise'],
      ['Copy from a Character…', 'Copy from a Character'],
    ]) {
      await click(byText(button));
      expect(titles()).toEqual(['Disguises', title]);
      pressKey('Escape', front());
      await settle(fixture);
      expect(titles()).toEqual(['Disguises']);
      expect(dialog.isOpen()).toBe(true);
    }
  });

  it('opens a portrait full screen from its row', async () => {
    await open();
    await click(document.querySelector<HTMLElement>('[data-testid="disguise-portrait-open"]')!);
    const viewer = document.querySelector('[role="dialog"][aria-label="Picture of Count Orlov"]')!;
    expect(viewer.querySelector('img')!.getAttribute('src')).toContain('/api/v1/files/f1');
    await click(viewer.querySelector<HTMLElement>('[aria-label="Close"]')!);
    expect(titles()).toEqual(['Disguises']);
  });
});

describe('the browser', () => {
  it('finds a disguise by name, alias or identity, wherever it is filed', async () => {
    await open();
    const search = async (term: string) => {
      const box = document.querySelector<HTMLInputElement>('input[type="search"]')!;
      box.value = term;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle(fixture);
    };
    await search('IN EXILE');
    expect(names()).toEqual(['Count Orlov']);
    await search('fenwick');
    expect(names()).toEqual(['Miss Fenwick']);
    expect(document.querySelector('[data-testid="disguise-folder-crumb"]')!.textContent).toBe('Governesses');
    await search('zzz');
    expect(document.body.textContent).toContain('No disguise answers to that.');
  });

  it('files a new disguise and a copy in the folder being browsed', async () => {
    await open(undefined, {
      'POST /api/v1/disguises?action=copy-from-character': { disguise: disguise('d4', { name: 'Mrs Brown', folder: 'Governesses' }) },
    });
    await click(byText('Governesses'));
    await click(byText('+ New Disguise'));
    expect(front().querySelector<HTMLSelectElement>('select[aria-label="Folder"]')!.value).toBe('Governesses');
    await click(byText('Cancel', front()));

    await click(byText('Copy from a Character…'));
    expect(front().textContent!.replace(/\s+/g, ' ')).toContain(
      'A tailor’s copy of a character’s outward particulars — name, aliases, pronouns, age, identity, description and physical description — made once, with no thread left between them. Give it a new name to wear their own face under a false one. It will hang in',
    );
    const copy = byText('Copy', front()) as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    await select(front().querySelector('select')!, 'c1');
    const name = front().querySelector<HTMLInputElement>('input')!;
    name.value = ' Mrs Brown ';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
    await click(copy);
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"Mrs Brown" is cut and stitched'));
    expect(server.writes()[0].body).toEqual({ characterId: 'c1', name: 'Mrs Brown', folder: 'Governesses' });
    // The copy is opened in the editor.
    await settle(fixture);
    expect(titles()).toEqual(['Disguises', 'Edit Mrs Brown']);
  });

  it('keeps the copy dialog open when the copy is refused', async () => {
    await open(undefined, {
      'POST /api/v1/disguises?action=copy-from-character': refusal('taken', 'NAME_TAKEN', { name: 'Vivienne' }),
    });
    await click(byText('Copy from a Character…'));
    await select(front().querySelector('select')!, 'c1');
    await click(byText('Copy', front()));
    await vi.waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        'A disguise called "Vivienne" already hangs on this shelf. Choose another name for the newcomer.',
      ),
    );
    expect(server.writes()[0].body).toEqual({ characterId: 'c1' });
    expect(titles()).toEqual(['Disguises', 'Copy from a Character']);
  });

  it('moves the selected disguises to a folder', async () => {
    await open(undefined, {
      'POST /api/v1/disguises?action=move-items': { disguises: [disguise('d1', { name: 'Count Orlov', folder: 'Governesses' })] },
    });
    await click(byText('Select'));
    await click(document.querySelector<HTMLElement>('[aria-label="Select Count Orlov"]')!);
    await click(byText('Move to folder…'));
    expect(document.body.textContent).toContain('who may wear a disguise stays exactly as it was');
    await click([...front().querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent!.trim() === 'Governesses')!);
    await click(byText('Move', front()));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"Count Orlov" now hangs in "Governesses"'));
    expect(server.writes()[0].body).toEqual({ disguiseIds: ['d1'], folder: 'Governesses' });
  });

  it('packs one away, duplicates one, and sends one to another shelf', async () => {
    await open(undefined, {
      'POST /api/v1/disguises?action=duplicate': { disguise: disguise('d5', { name: 'Count Orlov (copy)' }) },
      'POST /api/v1/disguises?action=move-to-tier': { disguise: COUNT },
    });
    await choose('Count Orlov', 'Archive');
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"Count Orlov" is packed away'));
    await choose('Count Orlov', 'Duplicate');
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"Count Orlov (copy)" hangs beside the original'));
    await choose('Count Orlov', 'Move to another shelf…');
    expect(titles().at(-1)).toBe('Move "Count Orlov" to another shelf');
    await select(document.querySelector<HTMLSelectElement>('#disguise-transfer-target')!, 'project:p1');
    await click(byText('Move', front()));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"Count Orlov" has changed lodgings'));
    expect(server.writes().map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: 'PUT', url: '/api/v1/disguises/d1', body: { archived: true } },
      { method: 'POST', url: '/api/v1/disguises?action=duplicate', body: { disguiseId: 'd1' } },
      {
        method: 'POST',
        url: '/api/v1/disguises?action=move-to-tier',
        body: { disguiseId: 'd1', from: { scope: 'general', id: null }, to: { scope: 'project', id: 'p1' } },
      },
    ]);
  });
});

describe('deleting a disguise', () => {
  it('counts the letters before it asks, then deletes', async () => {
    const letter = { fromName: 'Hobson', sentAt: '', body: '…' };
    await open(undefined, {
      'GET /api/v1/disguises/d1?action=held-mail': { letters: [{ ...letter, id: 'l1' }, { ...letter, id: 'l2' }] },
    });
    await choose('Count Orlov', 'Delete');
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"Count Orlov" has gone up the chimney'));
    expect(dialogs.confirm).toHaveBeenCalledWith({
      body: 'Burn "Count Orlov" for good? Its portraits go with it, and the face can never be worn again. 2 letters are waiting for it, and will be destroyed unread.',
      confirmLabel: 'Delete disguise',
      tone: 'danger',
    });
    expect(server.writes()).toMatchObject([{ method: 'DELETE', url: '/api/v1/disguises/d1' }]);
  });

  it('still asks when the letters could not be counted, and sends nothing when declined', async () => {
    await open(undefined, { 'GET /api/v1/disguises/d1?action=held-mail': refusal('No', 'BROKEN', {}, 500) });
    dialogs.confirm.mockResolvedValueOnce(false);
    await choose('Count Orlov', 'Delete');
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalled());
    expect(dialogs.confirm.mock.calls[0][0].body).toContain('Any letters waiting for it would be destroyed unread.');
    await settle(fixture);
    expect(server.writes()).toEqual([]);
  });
});

describe('the panel', () => {
  it('is pinned to one shelf and its list grows', async () => {
    configure();
    ({ fixture } = mount(PanelHost));
    await loaded();
    expect(document.querySelector('#disguises-container-select')).toBeNull();
    expect(document.querySelector('.overflow-y-auto')).toBeNull();
    expect(names()).toEqual(['Mr Smith']);
  });
});
