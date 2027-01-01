import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { characterAlbumView, filesView, photosView, storeView, type LibraryView } from '@/lib/library/views';

import { clearBody, mount, pressKey, pressMouse } from '../../testing/dom';
import { createTestQueryClient, routedFetch, type RouteAnswer, type RecordedRequest } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { LibraryBrowser } from './library-browser';
import type { LibraryEntry } from './library-source';

const T = '2026-11-02T12:00:00.000Z';
const file = (path: string, more: Record<string, unknown> = {}) => ({
  id: `link-${path}`,
  mountPointId: 'mp-shelf',
  relativePath: path,
  fileName: path.split('/').pop(),
  fileType: path.endsWith('.md') ? 'markdown' : 'blob',
  source: 'database',
  description: '',
  fileSizeBytes: 1024,
  lastModified: T,
  createdAt: T,
  updatedAt: T,
  conversionStatus: 'skipped',
  linkGroupId: null,
  originalMimeType: path.endsWith('.webp') ? 'image/webp' : null,
  ...more,
});
const CAPABILITIES = { canWrite: true, canDelete: true, canCreateFolder: true, canMoveIn: true, canMoveOut: true, canConvert: false };
const store = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, mountType: 'database', storeType: 'documents', enabled: true, conversionStatus: 'idle', scanStatus: 'idle', ...more });

const ROUTES: Record<string, RouteAnswer> = {
  'GET /api/v1/mount-points': { mountPoints: [store('mp-shelf', 'Cog Shelf'), store('mp-attic', 'Attic')] },
  'GET /api/v1/mount-points/mp-shelf': { mountPoint: { ...store('mp-shelf', 'Cog Shelf'), capabilities: CAPABILITIES } },
  'GET /api/v1/mount-points/mp-shelf/files': {
    files: [file('notes.md'), file('gown.webp'), file('drafts/letter.md'), file('drafts/hat.webp')],
    folders: ['drafts'],
  },
  'GET /api/v1/mount-points/mp-attic/files': { files: [], folders: ['trunk'] },
};

@Component({
  selector: 'qt-spec-library-host',
  imports: [LibraryBrowser],
  template: `
    <qt-library-browser [view]="view()" [picking]="picking()" [footerActions]="extra" [canOpenStores]="true" (picked)="picks.push($event)" (storeOpened)="stores.push($event)" (avatarChanged)="avatars = avatars + 1" />
    <ng-template #extra let-folder><button type="button">New document in {{ folder || 'the top' }}</button></ng-template>
  `,
})
class Host {
  readonly view = signal<LibraryView>(storeView('mp-shelf'));
  readonly picking = signal(false);
  readonly picks: LibraryEntry[] = [];
  readonly stores: string[] = [];
  avatars = 0;
}

const confirm = vi.fn(async (_options: unknown) => true);
let requests: RecordedRequest[];
let fixture: ComponentFixture<Host>;

function open(view: LibraryView, routes: Record<string, RouteAnswer> = {}): Host {
  const stub = routedFetch({ ...ROUTES, ...routes });
  requests = stub.requests;
  vi.stubGlobal('fetch', stub.fetchImpl);
  TestBed.configureTestingModule({
    providers: [
      provideTanStackQuery(() => createTestQueryClient()),
      { provide: DialogService, useValue: { confirm } },
      fakeSession().provider,
    ],
  });
  fixture = mount(Host).fixture;
  fixture.componentInstance.view.set(view);
  return fixture.componentInstance;
}
const page = () => document.body;
const button = (name: string) =>
  [...page().querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);
const press = async (name: string) => {
  await vi.waitFor(() => expect(button(name), name).toBeTruthy());
  button(name)!.click();
  await fixture.whenStable();
};
const menu = async (of: string, action: string) => {
  await press(`Actions for ${of}`);
  page().querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click();
  await fixture.whenStable();
};
const rows = () => [...page().querySelectorAll('[data-testid="document-row"], [data-testid="document-tile"]')].map((row) => row.getAttribute('data-path'));
const said = () => TestBed.inject(ToastService).toasts().map((toast) => toast.message);
const sent = (method: string) => requests.filter((r) => r.method === method);

beforeEach(() => confirm.mockClear());
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('LibraryBrowser', () => {
  it('lists a folder at a time by name, with the store’s name, count and size', async () => {
    open(storeView('mp-shelf'));
    await vi.waitFor(() => expect(rows()).toEqual(['gown.webp', 'notes.md']));
    expect(page().textContent).toContain('Cog Shelf');
    expect(page().textContent).toContain('4 files · 4.0 KB');
    expect(button('New document in the top')).toBeTruthy();
    await press('drafts');
    expect(rows()).toEqual(['drafts/hat.webp', 'drafts/letter.md']);
    expect(button('New document in drafts')).toBeTruthy();
  });

  it('searches every folder and says which each hit is in', async () => {
    open(storeView('mp-shelf'));
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const box = page().querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(box.getAttribute('aria-label')).toBe('Search this store');
    box.value = 'LETTER';
    box.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(rows()).toEqual(['drafts/letter.md']);
    expect(page().querySelector('[data-testid="document-row"]')!.textContent).toContain('drafts');
    box.value = 'nothing like it';
    box.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(page().textContent).toContain('Nothing by that name.');
  });

  it('remembers tiles or rows under the view’s key', async () => {
    open(storeView('mp-shelf'));
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await press('Pictures');
    expect(page().querySelectorAll('[data-testid="document-tile"]')).toHaveLength(2);
    expect(button('Pictures')!.getAttribute('aria-pressed')).toBe('true');
    expect(button('Open gown.webp')).toBeTruthy();
    expect(window.localStorage.getItem('quilltap.documentBrowser.layout')).toBe('grid');
  });

  it('renames in place, once, with Enter', async () => {
    open(storeView('mp-shelf'), { 'PATCH /api/v1/mount-points/mp-shelf/files/notes.md': { success: true } });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await menu('notes.md', 'rename');
    const box = page().querySelector<HTMLInputElement>('input[aria-label="Rename notes.md"]')!;
    expect(box.value).toBe('notes.md');
    box.value = 'ledger.md';
    box.dispatchEvent(new Event('input'));
    pressKey('Enter', box);
    await vi.waitFor(() => expect(said()).toEqual(['Renamed to "ledger.md"']));
    await vi.waitFor(() => expect(page().querySelector('input[aria-label="Rename notes.md"]')).toBeNull());
    expect(sent('PATCH').map((r) => r.body)).toEqual([{ rename: 'ledger.md' }]);
  });

  it('asks before a delete, then lists the uses of a file still in use and deletes it from them', async () => {
    const url = '/api/v1/mount-points/mp-shelf/files/gown.webp';
    open(storeView('mp-shelf'), {
      [`DELETE ${url}`]: new Response(
        JSON.stringify({
          error: 'In use',
          details: { code: 'FILE_HAS_ASSOCIATIONS', associations: { characters: [{ id: 'c', name: 'Bertram', usage: 'default' }], messages: [{ chatId: 'k', chatName: 'Tea', messageId: 'm' }] } },
        }),
        { status: 400 },
      ),
      [`DELETE ${url}?dissociate=true`]: { success: true },
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await menu('gown.webp', 'delete');
    await vi.waitFor(() => expect(said()).toEqual(['1 file deleted']));
    const bodies = confirm.mock.calls.map(([options]) => (options as { body: string }).body);
    expect(bodies[0]).toBe('Delete "gown.webp"? It goes for good, and links to it elsewhere will find nothing.');
    expect(bodies[1]).toContain('• Bertram’s portrait');
    expect(bodies[1]).toContain('• attached to a message in “Tea”');
    expect(sent('DELETE').map((r) => r.url)).toEqual([url, `${url}?dissociate=true`]);
  });

  describe('deleting a folder', () => {
    const url = '/api/v1/mount-points/mp-shelf?action=delete-folder';
    const bodies = () => confirm.mock.calls.map(([options]) => (options as { body: string }).body);
    const remove = async (folder: string) => {
      await press(`Folder actions for ${folder}`);
      await press('Delete');
    };
    /** Refuses the delete, naming a use, until it says `dissociate`. */
    const refuseInUse = () => {
      const deletes: unknown[] = [];
      const routed = globalThis.fetch;
      vi.stubGlobal('fetch', async (to: string, init?: RequestInit) => {
        if (String(to) !== url) return routed(to, init);
        const body = JSON.parse(String(init?.body));
        deletes.push(body);
        if (body.dissociate) return new Response('{}');
        const associations = { characters: [{ id: 'c', name: 'Bertram', usage: 'default' }], messages: [] };
        return new Response(JSON.stringify({ error: 'In use', details: { code: 'FILE_HAS_ASSOCIATIONS', associations } }), { status: 400 });
      });
      return deletes;
    };

    it('counts every file in it, though the view shows only the pictures', async () => {
      open(
        { ...storeView('mp-shelf'), imagesOnly: true },
        {
          'GET /api/v1/mount-points/mp-shelf/files': {
            files: [file('gown.webp'), file('drafts/letter.md'), file('drafts/hat.webp'), file('trip/one.md'), file('trip/far/two.md')],
            folders: ['drafts', 'trip', 'trip/far'],
          },
          [`POST ${url}`]: { deletedFiles: 2 },
        },
      );
      await vi.waitFor(() => expect(rows()).toEqual(['gown.webp']));
      await remove('trip');
      await vi.waitFor(() => expect(said()).toEqual(['Folder removed']));
      await remove('drafts');
      expect(bodies()).toEqual([
        'Delete the folder "trip" and the 2 files inside it? They go for good.',
        'Delete the folder "drafts" and the 2 files inside it? They go for good.',
      ]);
    });

    it('lists the uses of the files inside, then deletes them from those uses', async () => {
      open(storeView('mp-shelf'));
      const deletes = refuseInUse();
      await vi.waitFor(() => expect(rows()).toHaveLength(2));
      await remove('drafts');
      await vi.waitFor(() => expect(said()).toEqual(['Folder removed']));
      expect(bodies()[1]).toContain('Files in the folder “drafts” are still in use:');
      expect(bodies()[1]).toContain('• Bertram’s portrait');
      expect(deletes).toEqual([
        { path: 'drafts', recursive: true },
        { path: 'drafts', recursive: true, dissociate: true },
      ]);
    });

    it('keeps the folder when the second question is answered no', async () => {
      open(storeView('mp-shelf'));
      const deletes = refuseInUse();
      confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await vi.waitFor(() => expect(rows()).toHaveLength(2));
      await remove('drafts');
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
      await fixture.whenStable();
      expect(deletes).toEqual([{ path: 'drafts', recursive: true }]);
      expect(said()).toEqual([]);
    });
  });

  it('moves selected files to a folder of another store', async () => {
    open(storeView('mp-shelf'), { 'POST /api/v1/mount-points/mp-shelf?action=move-file': { success: true } });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await press('Select');
    expect(button('Move…')!.disabled).toBe(true);
    page().querySelector<HTMLInputElement>('input[aria-label="Select notes.md"]')!.click();
    await fixture.whenStable();
    await press('Move…');
    await vi.waitFor(() => expect(page().querySelector('[role="dialog"] select')).not.toBeNull());
    const dialog = page().querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Move "notes.md" to a folder');
    expect([...dialog.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Attic', 'Cog Shelf (this store)']);
    const select = dialog.querySelector('select')!;
    select.value = 'mp-attic';
    select.dispatchEvent(new Event('change'));
    await press('trunk');
    await press('Move');
    await vi.waitFor(() => expect(said()).toEqual(['1 file moved']));
    expect(sent('POST')[0].body).toEqual({ sourcePath: 'notes.md', destMountPointId: 'mp-attic', destPath: 'trunk/notes.md' });
    expect(page().querySelector('[role="dialog"]')).toBeNull();
  });

  it('offers what may be taken out of an archived character’s vault, and nothing that puts something in', async () => {
    const vault = { ...store('mp-shelf', 'Cog Shelf', { storeType: 'character' }), ownerArchived: true };
    open(storeView('mp-shelf'), {
      'GET /api/v1/mount-points': { mountPoints: [vault, store('mp-attic', 'Attic')] },
      'GET /api/v1/mount-points/mp-shelf': { mountPoint: { ...vault, capabilities: { ...CAPABILITIES, canWrite: false, canCreateFolder: false, canMoveIn: false } } },
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const offered = async (of: string) => {
      await press(of);
      const items = [...page().querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim());
      await press(of);
      return items;
    };
    expect(await offered('Actions for notes.md')).toEqual(['Open', 'Move to…', 'Copy to…', 'Hard link to…', 'Download', 'Delete']);
    expect(await offered('Folder actions for drafts')).toEqual(['Move to…', 'Copy to…', 'Delete']);
    expect(button('New folder')).toBeUndefined();
    expect(page().querySelector('input[aria-label="Upload files into this folder"]')).toBeNull();

    await press('Select');
    for (const name of ['Move…', 'Copy…', 'Delete']) expect(button(name), name).toBeTruthy();
    page().querySelector<HTMLInputElement>('input[aria-label="Select notes.md"]')!.click();
    await fixture.whenStable();
    await press('Move…');
    await vi.waitFor(() => expect(page().querySelector('[role="dialog"] select')).not.toBeNull());
    expect([...page().querySelectorAll('[role="dialog"] option')].map((o) => o.textContent)).toEqual(['Attic']);
  });

  it('keeps the one file an archived character cannot be woken without, alone and in a selection', async () => {
    const vault = { ...store('mp-shelf', 'Cog Shelf', { storeType: 'character' }), ownerArchived: true };
    open(storeView('mp-shelf'), {
      'GET /api/v1/mount-points': { mountPoints: [vault, store('mp-attic', 'Attic')] },
      'GET /api/v1/mount-points/mp-shelf': { mountPoint: { ...vault, capabilities: { ...CAPABILITIES, canWrite: false, canCreateFolder: false, canMoveIn: false } } },
      'GET /api/v1/mount-points/mp-shelf/files': { files: [file('notes.md'), file('properties.json')], folders: [] },
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await press('Actions for properties.json');
    expect([...page().querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim())).toEqual(['Open', 'Copy to…', 'Hard link to…', 'Download']);
    await press('Actions for properties.json');
    await press('Select');
    for (const name of ['notes.md', 'properties.json']) page().querySelector<HTMLInputElement>(`input[aria-label="Select ${name}"]`)!.click();
    await fixture.whenStable();
    expect([button('Move…'), button('Copy…')?.textContent?.trim(), button('Delete')]).toEqual([undefined, 'Copy…', undefined]);
  });

  it('names what the copy of a folder left behind', async () => {
    const leftOut = ['drafts/a.blend', 'drafts/b.blend', 'drafts/c.blend', 'drafts/twin.md'];
    open(storeView('mp-shelf'), { 'POST /api/v1/mount-points/mp-shelf?action=copy-folder': { files: 2, leftOut } });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await press('Folder actions for drafts');
    await press('Copy to…');
    await vi.waitFor(() => expect(page().querySelector('[role="dialog"] select')).not.toBeNull());
    const select = page().querySelector<HTMLSelectElement>('[role="dialog"] select')!;
    select.value = 'mp-attic';
    select.dispatchEvent(new Event('change'));
    await press('trunk');
    await press('Copy');
    await vi.waitFor(() => expect(said()).toHaveLength(2));
    expect(sent('POST')[0].body).toEqual({ fromPath: 'drafts', toPath: 'trunk/drafts', destMountPointId: 'mp-attic' });
    expect(said()[0]).toBe('Folder "drafts" copied');
    expect(said()[1]).toContain('drafts/a.blend, drafts/b.blend, drafts/c.blend and 1 more');
  });

  it('files an upload in the folder being browsed, unless the store holds those bytes already', async () => {
    const matches = [{ matches: [{ mountPointId: 'mp-shelf', relativePath: 'drafts/old.md' }] }, { matches: [] }];
    const put = vi.fn();
    open(storeView('mp-shelf'));
    const routed = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('find-by-sha256')) return new Response(JSON.stringify(matches.shift()));
      if (init?.method === 'PUT') {
        put(url, (init.body as FormData).get('force'));
        return new Response('{}');
      }
      return routed(url, init);
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await press('drafts');
    const picker = page().querySelector<HTMLInputElement>('input[aria-label="Upload files into this folder"]')!;
    Object.defineProperty(picker, 'files', { value: [new File(['a'], 'same.md'), new File(['b'], 'fresh.md')] });
    picker.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(said()).toEqual(['same.md is already in this store, at drafts/old.md', '1 file filed']));
    expect(put.mock.calls).toEqual([['/api/v1/mount-points/mp-shelf/files/drafts/fresh.md', 'true']]);
  });

  it('hands a file over in pick mode and keeps its menu', async () => {
    const host = open(storeView('mp-shelf'));
    host.picking.set(true);
    await press('notes.md');
    expect(host.picks.map((entry) => entry.id)).toEqual(['link-notes.md']);
    expect(page().querySelector('[role="dialog"]')).toBeNull();
    expect(button('Actions for notes.md')).toBeTruthy();
  });

  it('opens a file in the viewer, and Pascal’s tools on the workbench', async () => {
    open(storeView('mp-shelf'), {
      'GET /api/v1/mount-points/mp-shelf/files': { files: [file('tools/coin.tool.json', { fileType: 'json' }), file('gown.webp')], folders: ['tools'] },
    });
    await press('gown.webp');
    const dialog = page().querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('gown.webp · read-only');
    await press('Close');
    await press('tools');
    const openTab = vi.spyOn(TestBed.inject(WorkspaceService), 'openTab').mockReturnValue('tab');
    await menu('coin.tool.json', 'workbench');
    expect(openTab).toHaveBeenCalledWith('custom-tools', { mountPointId: 'mp-shelf', path: 'tools/coin.tool.json' });
  });

  it('says where else a hard-linked file is and goes to another store', async () => {
    const host = open(storeView('mp-shelf'), {
      'GET /api/v1/mount-points/mp-shelf/files': { files: [file('notes.md', { linkGroupId: 'g' })], folders: [] },
      'GET /api/v1/mount-points/mp-shelf/files/notes.md?action=links': {
        linkGroupId: 'g',
        locations: [
          { linkId: 'a', mountPointId: 'mp-shelf', mountPointName: 'Cog Shelf', relativePath: 'notes.md', self: true, grouped: true },
          { linkId: 'b', mountPointId: 'mp-attic', mountPointName: 'Attic', relativePath: 'trunk/notes.md', self: false, grouped: true },
        ],
      },
    });
    await vi.waitFor(() => expect(page().textContent).toContain('Hard-linked'));
    await menu('notes.md', 'show-links');
    await press('Go there');
    expect(host.stores).toEqual(['mp-attic']);
    expect(page().querySelector('[role="dialog"]')).toBeNull();
  });

  it('describes a stored picture and closes once saved', async () => {
    open(storeView('mp-shelf'), { 'PATCH /api/v1/mount-points/mp-shelf/files/gown.webp': { success: true } });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await menu('gown.webp', 'describe');
    expect(button('Save')!.disabled).toBe(true);
    const field = page().querySelector('textarea')!;
    field.value = 'A green gown';
    field.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    await press('Save');
    await vi.waitFor(() => expect(page().querySelector('[role="dialog"]')).toBeNull());
    expect(sent('PATCH')[0].body).toEqual({ description: 'A green gown' });
  });

  it('closes an untouched description at once, and asks before throwing a typed one away (#970)', async () => {
    open(storeView('mp-shelf'));
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const dialog = () => page().querySelector<HTMLElement>('[role="dialog"]');
    await menu('gown.webp', 'describe');
    pressKey('Escape', dialog()!);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(confirm).not.toHaveBeenCalled();

    await menu('gown.webp', 'describe');
    const field = page().querySelector('textarea')!;
    field.value = 'A green gown';
    field.dispatchEvent(new Event('input'));
    pressMouse(dialog()!.parentElement!);
    await fixture.whenStable();
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(false);
    pressKey('Escape', field);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toMatchObject({ confirmLabel: 'Discard changes', cancelLabel: 'Keep editing' });
    await fixture.whenStable();
    expect(page().querySelector('textarea')!.value).toBe('A green gown');
    pressKey('Escape', field);
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('stays put on Escape while a description is being saved', async () => {
    let answer!: (response: Response) => void;
    open(storeView('mp-shelf'), {
      'PATCH /api/v1/mount-points/mp-shelf/files/gown.webp': () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await menu('gown.webp', 'describe');
    const field = page().querySelector('textarea')!;
    field.value = 'A green gown';
    field.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    button('Save')!.click();
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    pressKey('Escape', field);
    // The question is reached by a lazy import, so give it time to be asked.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(confirm).not.toHaveBeenCalled();
    expect(page().querySelector('[role="dialog"]')).not.toBeNull();
    answer(new Response(JSON.stringify({ success: true }), { status: 200 }));
    await vi.waitFor(() => expect(page().querySelector('[role="dialog"]')).toBeNull());
  });

  it('says so while a store is being found and when there is none', async () => {
    open(filesView(), { 'GET /api/v1/mount-points': { mountPoints: [] } });
    await vi.waitFor(() => expect(page().textContent).toContain('Quilltap Uploads has not been built yet. A restart of Quilltap ought to raise it.'));
  });
});

describe('LibraryBrowser: the picture views', () => {
  const album = {
    'GET /api/v1/characters/char-1': { character: { id: 'char-1', name: 'Bertram', characterDocumentMountPointId: 'mp-shelf' } },
    'GET /api/v1/mount-points/mp-shelf/files': { files: [file('photos/a.webp'), file('photos/b.webp'), file('letters/c.md')], folders: ['photos', 'letters'] },
    'GET /api/v1/characters': { characters: [] },
    'GET /api/v1/images/link-photos/a.webp': { data: {} },
    'GET /api/v1/images/link-photos/b.webp': { data: {} },
    'POST /api/v1/characters/char-1?action=avatar': { success: true },
  };

  it('opens an album picture in the picture viewer and walks the album', async () => {
    open(characterAlbumView('char-1'), album);
    await press('Open a.webp');
    const viewer = () => page().querySelector('[role="dialog"]')!;
    expect(viewer().getAttribute('aria-label')).toBe('Image viewer: a.webp');
    expect(button('Previous image (Left Arrow)')).toBeUndefined();
    pressKey('ArrowRight', document.body);
    await vi.waitFor(() => expect(viewer().getAttribute('aria-label')).toBe('Image viewer: b.webp'));
    expect(button('Next image (Right Arrow)')).toBeUndefined();
    pressKey('Escape', document.body);
    await vi.waitFor(() => expect(page().querySelector('[role="dialog"]')).toBeNull());
  });

  it('goes to a hard link in an album whose photos folder is a symbolic link (#1150)', async () => {
    const at = (relativePath: string, self: boolean) => ({ linkId: `link-${relativePath}`, mountPointId: 'mp-shelf', mountPointName: 'Cog Shelf', relativePath, self, grouped: true });
    open(photosView('mp-shelf'), {
      'GET /api/v1/mount-points/mp-shelf/files': {
        files: [file('pictures/dusk.webp', { linkGroupId: 'g', linkCount: 2 }), file('pictures/1926/dusk.webp', { linkGroupId: 'g', linkCount: 2 })],
        folders: ['pictures', 'pictures/1926'],
        albumFolder: 'pictures',
      },
      'GET /api/v1/mount-points/mp-shelf/files/pictures/dusk.webp?action=links': {
        linkGroupId: 'g',
        locations: [at('pictures/dusk.webp', true), at('pictures/1926/dusk.webp', false)],
      },
    });
    await vi.waitFor(() => expect(rows()).toEqual(['pictures/dusk.webp']));
    await menu('dusk.webp', 'show-links');
    await press('Go there');
    await vi.waitFor(() => expect(rows()).toEqual(['pictures/1926/dusk.webp']));
  });

  it('sets the avatar from the menu and tells its host', async () => {
    const host = open(characterAlbumView('char-1'), album);
    await vi.waitFor(() => expect(rows()).toEqual(['photos/a.webp', 'photos/b.webp']));
    await menu('a.webp', 'set-avatar');
    await vi.waitFor(() => expect(host.avatars).toBe(1));
    expect(sent('POST')[0].body).toEqual({ imageId: 'link-photos/a.webp' });
    expect(said()).toEqual(['Avatar updated!']);
  });

  it('shows My Photos as a flat wall with its own detail card, and deletes from it', async () => {
    const kept = { linkId: 'k1', mountPointId: 'mp-shelf', relativePath: 'photos/dusk.webp', fileName: 'dusk.webp', mimeType: 'image/webp', sha256: 'abc', fileSizeBytes: 9, keptAt: T, caption: 'Dusk', tags: ['garden'], generationPromptExcerpt: 'a garden at dusk', linkSummary: { count: 1, linkers: [{ linkId: 'k1', mountPointId: 'mp-shelf', mountPointName: 'Cog Shelf', mountStoreType: 'documents', relativePath: 'photos/dusk.webp', linkedBy: null }] } };
    open(photosView(), {
      'GET /api/v1/photos?limit=60&offset=0': { entries: [kept], total: 1, hasMore: false },
      'DELETE /api/v1/mount-points/mp-shelf/files/photos/dusk.webp': { success: true },
    });
    await vi.waitFor(() => expect(page().textContent).toContain('1 picture'));
    expect(page().querySelector('input[type="file"]')).toBeNull();
    await press('Open dusk.webp');
    const card = page().querySelector<HTMLElement>('[role="dialog"]')!;
    for (const words of ['Dusk', 'a garden at dusk', 'garden', 'Linked in 1 place', 'Cog Shelf', 'Album', 'sha256: abc']) expect(card.textContent).toContain(words);
    await vi.waitFor(() => expect(button('Delete')).toBeTruthy());
    await press('Delete');
    await vi.waitFor(() => expect(said()).toEqual(['1 file deleted']));
    await vi.waitFor(() => expect(page().querySelector('[role="dialog"]')).toBeNull());
  });
});
