import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import type { DocumentStore } from '@/lib/library/document-stores';
import { queryKeys } from '@/lib/query/keys';

import { clearBody } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { StoreDetail } from './store-detail';
import { button, buttons, dialog, field, mountScriptorium, store, text, type } from './spec-harness';

const RECORD = 'GET /api/v1/mount-points/s1';
const LEFTOVERS = 'GET /api/v1/mount-points/s1?action=leftovers';

async function show(fields: Partial<DocumentStore> = {}, more: Record<string, RouteAnswer> = {}) {
  let row = store(fields);
  const routes: Record<string, RouteAnswer> = {
    [RECORD]: () => ({ mountPoint: row }),
    'GET /api/v1/mount-points/s1/files': { files: [], folders: [] },
    [LEFTOVERS]: { leftovers: [], notShown: 0, notRead: 0, lookedAt: null },
    'PATCH /api/v1/mount-points/s1': ({ body }) => ({ mountPoint: (row = { ...row, ...(body as object) }) }),
    ...more,
  };
  const bed = await mountScriptorium(StoreDetail, { routes, inputs: { storeId: 's1' } });
  await bed.until(() => expect(text(bed.element)).not.toContain('Loading document store...'));
  return bed;
}

describe('qt-store-detail', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('marks the vault of an archived character', async () => {
    const { element } = await show({ storeType: 'character', ownerArchived: true });
    expect(text(element)).toContain('Field Notes Archived');
  });

  it('says where a folder’s store is, its patterns and its last scan’s failure', async () => {
    const { element } = await show({ enabled: false, scanStatus: 'error', lastScanError: 'No such folder' });
    const words = text(element);
    expect(words).toContain('Field Notes Frozen /papers/field-notes');
    expect(words).toContain('3 Indexed Files 2.0 KB Total Size Never Last Scanned No chunks Embedding Status');
    expect(words).toContain('Last Scan Error No such folder');
    // Never scanned: nobody has opened the folder here.
    expect(text(element.querySelector('.qt-alert-warning'))).toContain('Look over the path');
    expect(words).toContain('Include Patterns *.md *.txt Exclude Patterns .git');
    expect(button('Scan Now').getAttribute('title')).toBeNull();
  });

  it('shows no patterns for a database’s store, and offers to re-chunk', async () => {
    const { element } = await show({ mountType: 'database', basePath: '', chunkCount: 4, embeddedChunkCount: 1 });
    const words = text(element);
    expect(words).toContain('Database-backed Stored encrypted in the mount-index database.');
    expect(words).toContain('25% 1/4 chunks embedded');
    expect(words).not.toContain('Include Patterns');
    expect(button('Re-chunk').title).toBe('Rechunk all documents in this database-backed store');
  });

  it('says embedding is complete', async () => {
    const { element } = await show({ chunkCount: 4, embeddedChunkCount: 4 });
    expect(text(element)).toContain('Complete 4/4 chunks embedded');
  });

  it('renames the store and shows the new name', async () => {
    const { until, toasts, element, requests } = await show();
    button('Edit').click();
    await until(() => expect(dialog()).toBeTruthy());
    type(field('Name'), 'Travel Notes');
    button('Save Changes').click();
    await until(() => expect(dialog()).toBeNull());
    expect(text(element.querySelector('h1'))).toBe('Travel Notes');
    expect(toasts()).toEqual(['Document store updated successfully!']);
    expect(requests.find((r) => r.method === 'PATCH')!.body).toEqual({ name: 'Travel Notes' });
  });

  it('freezes the store, says so, and has the lists of places to save to read themselves again', async () => {
    const { until, element, requests } = await show({ mountType: 'database', basePath: '' });
    const invalidated = vi.spyOn(TestBed.inject(QueryClient), 'invalidateQueries');
    button('Edit').click();
    await until(() => expect(dialog()).toBeTruthy());
    field<HTMLInputElement>('Frozen').click();
    button('Save Changes').click();
    await until(() => expect(dialog()).toBeNull());
    expect(requests.find((r) => r.method === 'PATCH')!.body).toEqual({ enabled: false });
    await until(() => expect(text(element)).toContain('Frozen'));
    const filters = invalidated.mock.calls.map(([asked]) => asked);
    for (const queryKey of [
      queryKeys.photos.all, queryKeys.customTools.all, queryKeys.documents.accessibleStores(), queryKeys.chats.storeChoices, queryKeys.groups.storeLists, queryKeys.uiSearch.all,
    ]) expect(filters).toContainEqual({ queryKey });
  });

  it('says of a store that no scan has finished that it cannot be read yet', async () => {
    const { element } = await show({ enabled: false, lastScannedAt: null });
    expect(element.querySelector('.qt-badge-disabled')!.getAttribute('title')).toContain('not to be read just yet');
    expect(text(element.querySelector('.qt-alert-warning'))).toContain('has not been scanned here yet');
  });

  it.each<[string, Partial<DocumentStore>, number]>([
    ['a folder that has been scanned', { lastScannedAt: '2026-12-01T00:00:00.000Z', enabled: false }, 1],
    ['a folder that no scan has finished, and is frozen', { lastScannedAt: null, enabled: false }, 0],
    ['a database', { mountType: 'database' }, 0],
  ])('asks what interrupted saves left only where it may look: %s', async (_store, fields, asked) => {
    const { requests } = await show(fields);
    expect(requests.filter(({ url }) => url.endsWith('action=leftovers'))).toHaveLength(asked);
  });

  it('keeps the dialog when the name is refused', async () => {
    const { until, toasts } = await show({}, { 'PATCH /api/v1/mount-points/s1': () => jsonResponse({ error: 'That name is taken.' }, 409) });
    button('Edit').click();
    await until(() => expect(dialog()).toBeTruthy());
    button('Save Changes').click();
    await until(() => expect(toasts()).toEqual(['That name is taken.']));
    expect(dialog()).toBeTruthy();
  });

  it('scans, and says what was found or why not', async () => {
    const answers: unknown[] = [{ scanResult: { filesScanned: 5 }, embeddingJobsEnqueued: 0 }, jsonResponse({ error: 'Busy converting.' }, 409)];
    const { until, toasts } = await show({}, { 'POST /api/v1/mount-points/s1?action=scan': () => answers.shift() });
    button('Scan Now').click();
    await until(() => expect(toasts()).toEqual(['Scan complete: 5 files scanned, 0 embedding jobs queued']));
    await until(() => expect(button('Scan Now').disabled).toBe(false));
    button('Scan Now').click();
    await until(() => expect(toasts()).toContain('Busy converting.'));
    await until(() => expect(button('Scan Now').disabled).toBe(false));
  });

  it('says a store is not to be found, with the way back', async () => {
    const { fixture, element } = await show({}, { [RECORD]: () => jsonResponse({ error: 'Mount point not found' }, 404) });
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    expect(text(element)).toBe('Mount point not found Back to The Scriptorium');
    expect(buttons('Edit')).toHaveLength(0);
    button('Back to The Scriptorium').click();
    expect(closed).toBe(1);
  });
});
