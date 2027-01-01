import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoreLeftover, StoreLeftovers } from '@/lib/mount-index/store-leftovers.types';

import { clearBody } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { StoreLeftoversNotice } from './store-leftovers-notice';

const confirm = vi.fn(async (_options: unknown) => true);
const LIST = 'GET /api/v1/mount-points/s1?action=leftovers';
const REMOVE = 'POST /api/v1/mount-points/s1?action=remove-leftover';
const KEEP = 'POST /api/v1/mount-points/s1?action=keep-leftover';

const SAVE: StoreLeftover = { path: 'Letters/.tide.md.u.qtwrite', kind: 'unfinished-save', sizeBytes: 2048, mtimeMs: 1000, documentPath: 'Letters/tide.md', documentExists: true };
const COPY: StoreLeftover = { path: '.ledger.txt.u.qtkeep', kind: 'earlier-text', sizeBytes: 10, mtimeMs: 2000, documentPath: 'ledger.txt', documentExists: true };
const answer = (...leftovers: StoreLeftover[]): StoreLeftovers => ({ leftovers, notShown: 0, notRead: 0, lookedAt: '2027-01-01T00:00:00.000Z' });

function open(routes: Record<string, RouteAnswer>, inputs: Record<string, unknown> = {}) {
  const stub = routedFetch(routes);
  vi.stubGlobal('fetch', stub.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: DialogService, useValue: { confirm } }]);
  const fixture = TestBed.createComponent(StoreLeftoversNotice);
  for (const [name, value] of Object.entries({ storeId: 's1', ...inputs })) fixture.componentRef.setInput(name, value);
  const element = fixture.nativeElement as HTMLElement;
  document.body.appendChild(element);
  fixture.detectChanges();
  return { fixture, element, requests: stub.requests, toasts: () => TestBed.inject(ToastService).toasts().map(({ message }) => message) };
}
const text = (element: HTMLElement) => element.textContent!.replace(/\s+/g, ' ').trim();
const buttons = (element: HTMLElement, name: string) => [...element.querySelectorAll('button')].filter((b) => b.textContent?.trim() === name);

beforeEach(() => confirm.mockReset().mockResolvedValue(true));
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('qt-store-leftovers-notice', () => {
  it('draws nothing when there are none', async () => {
    const { element, fixture, requests } = open({ [LIST]: answer() });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await fixture.whenStable();
    expect(text(element)).toBe('');
  });

  it('says what each is, and what else there may be', async () => {
    const { element } = open({ [LIST]: { ...answer(SAVE, COPY, { ...SAVE, path: '.new.md.u.qtwrite', documentPath: 'new.md', documentExists: false }), notShown: 4, notRead: 1 } });
    await vi.waitFor(() => expect(text(element)).toContain(SAVE.path));
    const words = text(element);
    expect(words).toContain('The new text of an interrupted save of “tide.md”. That save never touched the document, which is still there.');
    expect(words).toContain('this may be its only sound copy; compare the two');
    expect(words).toContain('No document of that name exists, so this may be the only copy');
    expect(words).toContain('And 4 more');
    expect(words).toContain('One place in the folder could not be looked into');
  });

  it('says so when nobody could look', async () => {
    const { element } = open({ [LIST]: () => jsonResponse({ error: "The store's folder does not exist." }, 409) });
    await vi.waitFor(() => expect(text(element)).toContain("could not be ascertained. The store's folder does not exist."));
  });

  it('asks before it removes one for good, and sends it as it was listed', async () => {
    const lists = [answer(COPY), answer()];
    const { element, requests, toasts } = open({ [LIST]: () => lists.shift() ?? answer(), [REMOVE]: { mountPointId: 's1', path: COPY.path } });
    await vi.waitFor(() => expect(buttons(element, 'Remove')).toHaveLength(1));
    confirm.mockResolvedValueOnce(false);
    buttons(element, 'Remove')[0].click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0]).toEqual({
      body: 'Remove “.ledger.txt.u.qtkeep” for good? This is the earlier text of “ledger.txt”, and it may be the only complete copy. This cannot be undone.',
      confirmLabel: 'Remove file', tone: 'danger',
    });
    expect(requests.some(({ method }) => method === 'POST')).toBe(false);
    buttons(element, 'Remove')[0].click();
    await vi.waitFor(() => expect(text(element)).toBe(''));
    expect(requests.find(({ method }) => method === 'POST')?.body).toEqual({ path: COPY.path, sizeBytes: 10, mtimeMs: 2000 });
    expect(toasts()).toEqual(['“.ledger.txt.u.qtkeep” has been removed for good.']);
  });

  it('keeps one without asking, and says under what name', async () => {
    const answers = [{ keptAs: 'Letters/tide (unfinished save).md', leftoverRemoved: true }, { keptAs: 'b.md', leftoverRemoved: false }];
    const { element, toasts } = open({ [LIST]: answer(SAVE), [KEEP]: () => answers.shift() });
    await vi.waitFor(() => expect(buttons(element, 'Keep as a file')).toHaveLength(1));
    buttons(element, 'Keep as a file')[0].click();
    await vi.waitFor(() => expect(toasts()).toEqual(['Kept as “Letters/tide (unfinished save).md”, in plain sight.']));
    expect(confirm).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(buttons(element, 'Keep as a file')[0].disabled).toBe(false));
    buttons(element, 'Keep as a file')[0].click();
    await vi.waitFor(() => expect(toasts()).toContain('Kept as “b.md”, though the hidden file could not be removed and is still there as well.'));
  });

  it('tells a refusal in the server’s words, and reads the list again', async () => {
    const { element, requests, toasts } = open({ [LIST]: answer(SAVE), [REMOVE]: () => jsonResponse({ error: 'It has changed since it was listed.' }, 409) });
    await vi.waitFor(() => expect(buttons(element, 'Remove')).toHaveLength(1));
    buttons(element, 'Remove')[0].click();
    await vi.waitFor(() => expect(toasts()).toEqual(['It has changed since it was listed.']));
    await vi.waitFor(() => expect(requests.filter(({ method }) => method === 'GET')).toHaveLength(2));
  });

  it('offers no keeping of one whose name was cut, and nothing in a store that takes no changes', async () => {
    const { element } = open({ [LIST]: answer({ ...COPY, documentPath: null, documentExists: null }, SAVE) }, { canRemove: false, canKeep: false });
    await vi.waitFor(() => expect(buttons(element, 'Remove')).toHaveLength(2));
    expect(buttons(element, 'Keep as a file')).toHaveLength(1);
    expect([...element.querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
    expect(text(element)).toContain('This store takes no changes just now');
  });
});
