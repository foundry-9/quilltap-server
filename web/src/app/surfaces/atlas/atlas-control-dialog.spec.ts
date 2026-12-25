import { ChangeDetectionStrategy, Component, signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { WorkspaceTab } from '@/lib/workspace/types';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { AtlasPanel, AtlasView } from './atlas-control-dialog';
import { AtlasDialog } from './atlas-dialog';
import { ENTRIES, atlasFetch, entry } from './atlas-fixtures';

const LISTS = {
  'GET /api/v1/characters': { characters: [{ id: 'c1', name: 'Percival' }] },
  'GET /api/v1/projects': { projects: [{ id: 'p1', name: 'The Quest' }] },
  'GET /api/v1/groups': { groups: [] },
  'GET /api/v1/atlas': { entries: ENTRIES },
  'GET /api/v1/atlas?action=folders': { folders: [{ path: 'Devices' }, { path: 'Devices/Brass' }] },
  'GET /api/v1/projects/p1/atlas': { entries: [entry('yacht', { name: 'The Yacht' })] },
  'GET /api/v1/projects/p1/atlas?action=folders': { folders: [] },
  'GET /api/v1/characters/c1/atlas': { entries: [] },
  'GET /api/v1/characters/c1/atlas?action=folders': { folders: [] },
  'GET /api/v1/characters/c1/atlas?action=card-lorebook': { lorebook: { name: 'Harbour Tales', entryCount: 3, toFile: 2 } },
};

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p>the workspace</p>` })
class Shell {}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasPanel],
  template: `<qt-atlas-panel [container]="container" />`,
})
class PanelHost {
  readonly container = { scope: 'project' as const, id: 'p1' };
}

const toasts = { success: vi.fn(), error: vi.fn() };
const dialogs = { confirm: vi.fn(async () => true), alert: vi.fn(async () => undefined) };
let server: ReturnType<typeof atlasFetch>;
let queryClient: QueryClient;
let fixture: ComponentFixture<unknown>;

function configure(answers: Record<string, unknown> = {}, providers: Parameters<typeof configureQueryTestBed>[1] = []) {
  server = atlasFetch({ ...LISTS, ...answers });
  vi.stubGlobal('fetch', server.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient, [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
    ...providers,
  ]);
}
const loaded = async () => {
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="atlas-folder-bar"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Loading…');
  });
  await settle(fixture);
};
async function open(context?: Parameters<AtlasDialog['open']>[0], answers: Record<string, unknown> = {}) {
  configure(answers);
  ({ fixture } = mount(Shell));
  const dialog = TestBed.inject(AtlasDialog);
  dialog.open(context);
  await loaded();
  return dialog;
}
const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const names = () =>
  [...document.querySelectorAll('[data-testid="atlas-entry-row"] .qt-text[title]')].map((name) => name.getAttribute('title'));
const search = async (term: string) => {
  const box = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  box.value = term;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
};

afterEach(() => {
  clearBody();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the Atlas dialog', () => {
  it('opens on Quilltap General when nothing is named, sorted by name, and closes', async () => {
    const dialog = await open({ chatId: 'chat1' });
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('The Atlas');
    expect(document.querySelector('h1')).toBeNull();
    expect(document.querySelector('select')!.value).toBe('general:');
    expect(names()).toEqual(['Convertible', 'The Lighthouse']);
    await click(byText('Done'));
    expect(dialog.isOpen()).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('opens on the project named, afresh', async () => {
    const dialog = await open();
    dialog.open({ projectId: 'p1' });
    await settle(fixture);
    await vi.waitFor(() => expect(document.querySelector('select')!.value).toBe('project:p1'));
    await loaded();
    expect(names()).toEqual(['The Yacht']);
  });

  it('does not close under the editor, the wizard or the import', async () => {
    const dialog = await open();
    for (const button of ['+ New Entry', 'New Entry from Lore…', 'Import Lorebook…']) {
      await click(byText(button));
      const shown = document.querySelectorAll('[role="dialog"]');
      expect(shown).toHaveLength(2);
      pressKey('Escape', shown[1]);
      await settle(fixture);
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(dialog.isOpen()).toBe(true);
    }
  });
});

describe('the browser', () => {
  it('finds an entry by name, alias or look, wherever it is filed', async () => {
    await open();
    await search('LANDER');
    expect(names()).toEqual(['Convertible']);
    await search('red band');
    expect(names()).toEqual(['The Lighthouse']);
    await search('engine');
    expect(names()).toEqual(['Difference Engine']);
    expect(document.querySelector('[data-testid="atlas-folder-crumb"]')!.textContent).toBe('Devices › Brass');
    await search('zzz');
    expect(document.body.textContent).toContain('Nothing in the atlas answers to that.');
  });

  it('files a new entry in the folder being browsed, and exports that folder', async () => {
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:book', revokeObjectURL: () => {} }));
    await open(undefined, {
      'GET /api/v1/atlas?action=export-lorebook&folder=Devices': { fileName: 'devices.json', lorebook: { entries: {} }, count: 1 },
    });
    expect(byText('Export Lorebook').title).toBe('Export this atlas as a SillyTavern World Info file');
    await click(byText('Devices'));
    expect(byText('Export Lorebook').title).toBe('Export this folder as a SillyTavern World Info file');
    await click(byText('Export Lorebook'));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('1 entry bound up as a SillyTavern lorebook'));
    expect(saved).toEqual(['devices.json']);
    await click(byText('+ New Entry'));
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Folder"]')!.value).toBe('Devices');
  });

  it('says so when the export fails', async () => {
    await open(undefined, {
      'GET /api/v1/atlas?action=export-lorebook': () => new Response(JSON.stringify({ error: 'The press is jammed' }), { status: 500 }),
    });
    await click(byText('Export Lorebook'));
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The press is jammed'));
  });

  it('offers a character’s card’s lorebook while some is not filed', async () => {
    await open({ characterId: 'c1' });
    expect(document.body.textContent).toContain('Terra incognita — nothing charted here yet.');
    await vi.waitFor(() => expect(byText('Bring In the Card’s Lorebook (2)')).toBeTruthy());
    await click(byText('Bring In the Card’s Lorebook (2)'));
    expect(document.querySelectorAll('.qt-dialog-title')[1].textContent).toBe("Bring in the card's lorebook");
  });

  it('reads archived entries only when asked', async () => {
    await open();
    expect(server.requests.some((request) => request.url.includes('includeArchived'))).toBe(false);
    await click(document.querySelector<HTMLElement>('.qt-checkbox')!);
    await vi.waitFor(() => expect(server.requests.some((request) => request.url === '/api/v1/atlas?includeArchived=true')).toBe(true));
  });

  it('moves the selected entries to a folder', async () => {
    await open(undefined, { 'POST /api/v1/atlas?action=move-items': { entries: [entry('car', { folder: 'Devices' })] } });
    await click(byText('Select'));
    await click(document.querySelector<HTMLElement>('[aria-label="Select Convertible"]')!);
    await click(byText('Move to folder…'));
    expect(document.body.textContent).toContain('who is told of an entry stays exactly as it was');
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    await click([...dialog.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent!.trim() === 'Devices')!);
    await click(byText('Move', dialog));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"Convertible" now rests in "Devices"'));
    expect(server.writes()[0].body).toEqual({ entryIds: ['car'], folder: 'Devices' });
    expect(document.querySelector('[aria-label="Select Convertible"]')).toBeNull();
  });
});

describe('moving to another atlas', () => {
  it('sends the entry from its own tier to the one chosen', async () => {
    await open(undefined, { 'POST /api/v1/atlas?action=copy-to-tier': { entry: entry('new') } });
    await click(document.querySelector<HTMLElement>('[data-testid="atlas-entry-row"] [aria-haspopup="menu"]')!);
    await click(byText('Copy to another atlas…'));
    expect([...document.querySelectorAll('.qt-dialog-title')].at(-1)!.textContent).toBe('Copy "Convertible" to another atlas');
    const select = document.querySelector<HTMLSelectElement>('#atlas-transfer-target')!;
    select.value = 'project:p1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    await click(byText('Copy', [...document.querySelectorAll('[role="dialog"]')].at(-1)!));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('A fair copy of "Convertible" is on its way'));
    expect(server.writes()[0].body).toEqual({ entryId: 'car', from: { scope: 'general', id: null }, to: { scope: 'project', id: 'p1' } });
  });
});

describe('a picture', () => {
  it('opens full screen from its row, with its name, and closes', async () => {
    await open();
    await click(document.querySelector<HTMLElement>('[data-testid="atlas-entry-picture-open"]')!);
    const viewer = document.querySelector('[role="dialog"][aria-label="Picture of Convertible"]')!;
    expect(viewer.querySelector('img')!.getAttribute('src')).toContain('/api/v1/files/f1');
    expect(viewer.textContent).toContain('Convertible');
    expect(viewer.querySelector('[aria-label="Previous image (Left Arrow)"]')).toBeNull();
    await click(viewer.querySelector<HTMLElement>('[aria-label="Close"]')!);
    expect(document.querySelector('[aria-label="Picture of Convertible"]')).toBeNull();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });
});

describe('the other frames', () => {
  it('the tab opens on its payload’s character, bare, and re-reads when it comes to the front', async () => {
    const active: WritableSignal<boolean> = signal(true);
    const tab = signal({ id: 't', kind: 'atlas', title: 'Atlas', payload: { characterId: 'c1' } } as unknown as WorkspaceTab);
    configure({}, [{ provide: WorkspaceTabRef, useValue: { id: 't', tab, visible: active } }]);
    ({ fixture } = mount(AtlasView));
    await loaded();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.qt-atlas-tab')).toBeTruthy();
    expect([...document.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual(['Atlas']);
    expect(document.querySelector('select')!.value).toBe('character:c1');
    const refresh = vi.spyOn(queryClient, 'invalidateQueries');
    active.set(false);
    await settle(fixture);
    active.set(true);
    await settle(fixture);
    expect(refresh).toHaveBeenCalledWith({ queryKey: queryKeys.atlas.all });
  });

  it('the panel is pinned to one tier and its list grows', async () => {
    configure();
    ({ fixture } = mount(PanelHost));
    await loaded();
    expect(document.querySelector('#atlas-container-select')).toBeNull();
    expect(document.querySelector('h1')).toBeNull();
    expect(document.querySelector('.overflow-y-auto')).toBeNull();
    expect(names()).toEqual(['The Yacht']);
  });
});
