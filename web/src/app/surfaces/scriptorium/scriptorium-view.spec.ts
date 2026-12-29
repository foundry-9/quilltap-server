import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import { DEFAULT_SUBSYSTEM_DEFINITIONS } from '@/lib/foundry/subsystem-defaults';
import type { DocumentStore } from '@/lib/library/document-stores';
import { queryKeys } from '@/lib/query/keys';

import { clearBody } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { WorkspaceBackdropRegistry } from '../../workspace/workspace-backdrop';
import { ScriptoriumView } from './scriptorium-view';
import { button, dialog, field, mountScriptorium, store, text, type } from './spec-harness';

const LIST = 'GET /api/v1/mount-points';
const cards = () => [...document.querySelectorAll<HTMLElement>('.qt-entity-card')];
const card = (name: string) => cards().find((one) => text(one.querySelector('h2')) === name)!;

/** The server's stores: the list and each store's record answer from the same rows. */
function server(rows: DocumentStore[], more: Record<string, RouteAnswer> = {}): Record<string, RouteAnswer> {
  const routes: Record<string, RouteAnswer> = { [LIST]: () => ({ mountPoints: rows }) };
  for (const { id } of rows) {
    routes[`GET /api/v1/mount-points/${id}`] = () => ({ mountPoint: rows.find((row) => row.id === id) });
    routes[`GET /api/v1/mount-points/${id}/files`] = { files: [], folders: [] };
  }
  return { ...routes, ...more };
}

async function show(options: Parameters<typeof mountScriptorium>[1]) {
  const bed = await mountScriptorium(ScriptoriumView, options);
  await bed.until(() => expect(text(bed.element)).not.toMatch(/Loading document store/));
  return bed;
}

describe('qt-scriptorium-view', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('invites a first store when there is none', async () => {
    const { element, until } = await show({ routes: server([]) });
    expect(text(element.querySelector('h1'))).toContain('Scriptorium');
    expect(text(element)).toContain('No document stores yet');
    button('Add your first document store').click();
    await until(() => expect(dialog()).toBeTruthy());
    expect(text(dialog()!.querySelector('h2'))).toBe('Add Document Store');
  });

  it('says why the list could not be read', async () => {
    const { element } = await show({ routes: { [LIST]: () => jsonResponse({ error: 'The index is shut.' }, 500) } });
    expect(text(element)).toBe('Error: The index is shut.');
  });

  it('keeps an open store, and the dialog being filled in over it, when neither read can be refreshed', async () => {
    let down = false;
    const routes = server([store()]);
    const unless = (route: string) => () => (down ? jsonResponse({ error: 'Starting' }, 503) : (routes[route] as () => unknown)());
    const { until, toasts } = await show({
      routes: { ...routes, [LIST]: unless(LIST), 'GET /api/v1/mount-points/s1': unless('GET /api/v1/mount-points/s1') },
      payload: { storeId: 's1' },
    });
    await until(() => button('Edit'));
    button('Edit').click();
    await until(() => expect(dialog()).toBeTruthy());
    type(field('Name'), 'Typed, unsaved');
    down = true;
    await TestBed.inject(QueryClient).invalidateQueries({ queryKey: queryKeys.mountPoints.all });
    await until(() => expect(toasts()).toHaveLength(2));
    expect(field<HTMLInputElement>('Name').value).toBe('Typed, unsaved');
  });

  it('hands the Scriptorium’s picture to the workspace’s one backdrop', async () => {
    await show({ routes: server([]) });
    const picture = DEFAULT_SUBSYSTEM_DEFINITIONS.scriptorium.backgroundImage;
    expect(picture).toBeTruthy();
    expect(TestBed.inject(WorkspaceBackdropRegistry).entries()['tab-scriptorium']).toEqual({ url: picture, isSalon: false });
  });

  it('makes a store, and keeps the dialog when the server will not', async () => {
    const rows: DocumentStore[] = [];
    const refusal = 'A document store named "Letters" already exists.';
    let refuse = true;
    const { until, toasts, requests } = await show({
      routes: server(rows, {
        'POST /api/v1/mount-points': ({ body }) => {
          if (refuse) return jsonResponse({ error: refusal }, 409);
          const made = store({ id: 's9', ...(body as Partial<DocumentStore>) });
          rows.push(made);
          return { mountPoint: made };
        },
      }),
    });
    button('Add Document Store').click();
    await until(() => expect(dialog()).toBeTruthy());
    type(field('Name'), 'Letters');
    field<HTMLInputElement>('Database-backed — everything stays encrypted inside Quilltap').click();
    await until(() => expect(dialog()!.querySelector('[name="includePatterns"]')).toBeNull());
    button('Add Store').click();
    await until(() => expect(toasts()).toEqual([refusal]));
    expect(dialog()).toBeTruthy();

    refuse = false;
    button('Add Store').click();
    await until(() => expect(dialog()).toBeNull());
    expect(toasts()).toContain('Document store created successfully!');
    expect(card('Letters')).toBeTruthy();
    expect(requests.filter((r) => r.method === 'POST').at(-1)!.body).toEqual({
      name: 'Letters',
      basePath: '',
      mountType: 'database',
      storeType: 'documents',
    });
  });

  it('says a warning the server sends with a new store', async () => {
    const { until, toasts } = await show({
      routes: server([], { 'POST /api/v1/mount-points': { mountPoint: store(), warning: 'That folder is not there yet.' } }),
    });
    button('Add Document Store').click();
    await until(() => expect(dialog()).toBeTruthy());
    type(field('Name'), 'Letters');
    field<HTMLInputElement>('Database-backed — everything stays encrypted inside Quilltap').click();
    await until(() => expect(document.querySelector('[aria-label="Directory path"]')).toBeNull());
    button('Add Store').click();
    await until(() => expect(toasts()).toEqual(['That folder is not there yet.']));
    await until(() => expect(dialog()).toBeNull());
  });

  it('renames a store from its card', async () => {
    const rows = [store()];
    const { until, toasts } = await show({
      routes: server(rows, {
        'PATCH /api/v1/mount-points/s1': ({ body }) => ({ mountPoint: (rows[0] = { ...rows[0]!, ...(body as object) }) }),
      }),
    });
    button('Edit document store').click();
    await until(() => expect(dialog()).toBeTruthy());
    type(field('Name'), 'Travel Notes');
    button('Save Changes').click();
    await until(() => expect(dialog()).toBeNull());
    expect(toasts()).toEqual(['Document store updated successfully!']);
    expect(card('Travel Notes')).toBeTruthy();
  });

  it('asks before deleting, in words that fit where the documents are kept', async () => {
    const rows = [store(), store({ id: 's2', name: 'Letters', mountType: 'database', basePath: '' })];
    const { until, toasts, requests } = await show({
      routes: server(rows, { 'DELETE /api/v1/mount-points/s2': () => (rows.splice(1, 1), { success: true }) }),
    });
    button('Delete document store', card('Field Notes')).click();
    await until(() => expect(text(dialog())).toContain('The original files on disk will not be affected.'));
    button('Cancel', dialog()!).click();
    await until(() => expect(dialog()).toBeNull());
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false);

    button('Delete document store', card('Letters')).click();
    await until(() => expect(text(dialog())).toContain('so deleting it destroys the only copy of them.'));
    button('Delete document store', dialog()!).click();
    await until(() => expect(cards()).toHaveLength(1));
    expect(toasts()).toEqual(['Document store deleted successfully!']);
  });

  it('passes on what the server says about a store it could not make again', async () => {
    const rows = [store({ name: 'Quilltap General', mountType: 'database', basePath: '' })];
    const warning = 'The built-in document stores could not all be made.';
    const { until, toasts } = await show({
      routes: server(rows, { 'DELETE /api/v1/mount-points/s1': () => (rows.splice(0, 1), { message: 'Mount point deleted successfully', warning }) }),
    });
    button('Delete document store').click();
    await until(() => expect(dialog()).toBeTruthy());
    button('Delete document store', dialog()!).click();
    await until(() => expect(toasts()).toEqual([warning]));
    expect(card('Quilltap General')).toBeFalsy();
  });

  it('marks a store while it is scanned, then says what was found', async () => {
    const { until, toasts } = await show({
      routes: server([store()], { 'POST /api/v1/mount-points/s1?action=scan': { scanResult: { filesScanned: 3 }, embeddingJobsEnqueued: 2 } }),
    });
    // The scan's answer waits until it is let go.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (...asked: Parameters<typeof fetch>) => {
      if (String(asked[0]).endsWith('scan')) await held;
      return answer(...asked);
    });
    button('Scan', card('Field Notes')).click();
    await until(() => expect(button('Scanning...').disabled).toBe(true));
    release();
    await until(() => expect(button('Scan').disabled).toBe(false));
    expect(toasts()).toEqual(['Scan complete: 3 files scanned, 2 embedding jobs queued']);
  });

  it('marks a store whose scan was refused', async () => {
    const { until, toasts } = await show({
      routes: server([store()], { 'POST /api/v1/mount-points/s1?action=scan': () => jsonResponse({ error: 'The folder is gone.' }, 500) }),
    });
    button('Scan').click();
    await until(() => expect(toasts()).toEqual(['The folder is gone.']));
    await until(() => expect(text(card('Field Notes'))).toContain('Error'));
  });

  it('converts a folder’s store once it is confirmed, and says so', async () => {
    const rows = [store()];
    const { until, toasts } = await show({
      routes: server(rows, {
        'POST /api/v1/mount-points/s1?action=convert': () => {
          rows[0] = { ...rows[0]!, mountType: 'database', basePath: '', mayDeconvert: true };
          return { convertResult: { filesMigrated: 1, blobsWritten: 2, filesSkipped: 0, errors: [] }, previousBasePath: '/papers/field-notes' };
        },
      }),
    });
    button('Convert').click();
    await until(() => expect(text(dialog())).toContain('Convert “Field Notes” to Database-Backed Storage'));
    button('Convert', dialog()!).click();
    await until(() => expect(button('Deconvert')).toBeTruthy());
    expect(dialog()).toBeNull();
    expect(toasts()).toEqual([
      'Converted to database: 1 file migrated, 2 binary blobs. Your original files at /papers/field-notes remain on disk and are yours to keep or delete.',
    ]);
  });

  it('keeps the reason on the card when a store could not be written out', async () => {
    const { until, toasts, requests } = await show({
      routes: server([store({ mountType: 'database', basePath: '' })], {
        'POST /api/v1/mount-points/s1?action=deconvert': () => jsonResponse({ error: 'That directory is not empty.' }, 409),
      }),
    });
    button('Deconvert').click();
    await until(() => expect(dialog()).toBeTruthy());
    const path = document.querySelector<HTMLInputElement>('[aria-label="Directory path"]')!;
    const send = () => button('Deconvert', dialog()!);
    expect(send().disabled).toBe(true);
    type(path, 'papers');
    await until(() => expect(send().disabled).toBe(true));
    type(path, ' /papers/out ');
    await until(() => expect(send().disabled).toBe(false));
    send().click();
    await until(() => expect(toasts()).toEqual(['That directory is not empty.']));
    expect(requests.find((r) => r.url.endsWith('deconvert'))!.body).toEqual({ targetPath: '/papers/out' });
    await until(() => expect(document.querySelector('[title="That directory is not empty."]')).toBeTruthy());

    // The next opening starts afresh (#853).
    button('Deconvert').click();
    await until(() => expect(document.querySelector<HTMLInputElement>('[aria-label="Directory path"]')!.value).toBe(''));
  });

  it('opens the Add dialog as the first time, whatever was left in it (#853)', async () => {
    const { until } = await show({ routes: server([]) });
    const path = () => document.querySelector<HTMLInputElement>('[aria-label="Directory path"]')!;
    button('Add Document Store').click();
    await until(() => expect(dialog()).toBeTruthy());
    type(field('Name'), 'Letters');
    type(path(), '/papers');
    field<HTMLInputElement>('Obsidian Vault — filesystem with Obsidian-friendly defaults').click();
    const contents = field<HTMLSelectElement>('Contents');
    contents.value = 'character';
    contents.dispatchEvent(new Event('change', { bubbles: true }));
    button('Cancel', dialog()!).click();
    await until(() => expect(dialog()).toBeNull());

    button('Add Document Store').click();
    await until(() => expect(dialog()).toBeTruthy());
    expect(field<HTMLInputElement>('Name').value).toBe('');
    expect(path().value).toBe('');
    expect(field<HTMLSelectElement>('Contents').value).toBe('documents');
    expect(field<HTMLInputElement>('Filesystem — read/write documents on disk').checked).toBe(true);
  });

  it('opens a store in place from its card, and comes back', async () => {
    const { until, element } = await show({ routes: server([store()]) });
    card('Field Notes').click();
    await until(() => expect(text(element)).toContain('Indexed Files'));
    button('Back to The Scriptorium').click();
    await until(() => expect(cards()).toHaveLength(1));
  });

  it('follows the store its tab asks for, and another when a deep link re-opens it', async () => {
    const { until, element, payload } = await show({
      routes: server([store(), store({ id: 's2', name: 'Letters' })]),
      payload: { storeId: 's2' },
    });
    await until(() => expect(text(element.querySelector('h1'))).toBe('Letters'));
    payload.set({ storeId: 's1' });
    await until(() => expect(text(element.querySelector('h1'))).toBe('Field Notes'));
  });

  it('reads the list again when its tab comes back to the front', async () => {
    const rows = [store()];
    const { until, visible } = await show({ routes: server(rows) });
    visible.set(false);
    await until(() => expect(cards()).toHaveLength(1));
    rows.push(store({ id: 's2', name: 'Letters' }));
    visible.set(true);
    await until(() => expect(cards()).toHaveLength(2));
  });
});
