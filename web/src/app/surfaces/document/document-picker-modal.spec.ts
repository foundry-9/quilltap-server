/** Choosing a document: the chat's reach, the chat-less picker, and what each choice asks to open. */

import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { byText, clearBody } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import type { PickedDocument } from '../../workspace/doors';
import { LibraryBrowser } from '../library/library-browser';
import { DocumentPickerModal } from './document-picker-modal';

const store = (id: string, extra: object = {}) => ({ mountPointId: id, name: id, label: id, kind: 'document-store', mountType: 'database', storeType: 'documents', ...extra });
const recent = (id: string, extra: object = {}) => ({ id, filePath: `${id}.md`, scope: 'general', updatedAt: '2026-01-01T00:00:00.000Z', ...extra });

const NEAR = {
  stores: [store('Tall Shelf'), store('Rosalind Vault', { label: 'Rosalind', storeType: 'character' }), store('Guild', { isGroupStore: true }), store('Attic', { mountType: 'filesystem' })],
  projectLibrary: { mountPointId: 'project-store', name: 'Orchard Files', mountType: 'database' },
  generalLibrary: { mountPointId: 'general-store', name: 'Quilltap General', mountType: 'database' },
};

let routes: Record<string, RouteAnswer>;
let server: ReturnType<typeof routedFetch>;
const error = vi.fn();

@Component({
  selector: 'qt-picker-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentPickerModal],
  template: `<qt-document-picker-modal [chatId]="chatId()" projectId="p" projectName="The Orchard" (picked)="picked.push($event)" (closed)="closed = closed + 1" />`,
})
class Host {
  readonly chatId = signal<string | null>('c');
  readonly picked: PickedDocument[] = [];
  closed = 0;
}

beforeEach(() => {
  routes = {
    'GET /api/v1/chats/c?action=accessible-stores': NEAR,
    'GET /api/v1/chats/c?action=accessible-stores&all=true': { ...NEAR, stores: [...NEAR.stores, store('Far Shelf')] },
    'POST /api/v1/chats/c?action=recent-documents': { documents: [recent('letters', { isActive: true }), recent('sums', { scope: 'document_store', mountPoint: 'x', mountPointName: 'Ledgers' })] },
    'GET /api/v1/documents?action=accessible-stores': { ...NEAR, projectLibrary: null },
    'POST /api/v1/documents?action=recent-documents': { documents: [] },
  };
  server = routedFetch(routes);
  vi.stubGlobal('fetch', server.fetchImpl);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  clearBody();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(chatId: string | null = 'c') {
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: { error } }]);
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.chatId.set(chatId);
  document.body.append(fixture.nativeElement as HTMLElement);
  const text = () => document.body.textContent!.replace(/\s+/g, ' ');
  await vi.waitFor(async () => {
    await fixture.whenStable();
    expect(text()).toContain('Tall Shelf');
  });
  const press = async (label: string) => {
    [...document.querySelectorAll('button')].find((button) => button.textContent!.includes(label))!.click();
    await fixture.whenStable();
  };
  return { fixture, host: fixture.componentInstance, text, press, browser: () => fixture.debugElement.query(By.directive(LibraryBrowser)).componentInstance as LibraryBrowser };
}

describe('the sources', () => {
  it("are what the chat can reach, each store on one shelf, with the project's and the general library", async () => {
    const { text } = await open();
    for (const words of ['The Orchard files', 'Quilltap General, the store every chat shares', 'Vaults of characters in this chat', 'Rosalind', 'Group Files', 'Attic']) {
      expect(text()).toContain(words);
    }
    expect(text().split('Guild')).toHaveLength(2);
    expect(text()).toContain('Continue editing · General');
    expect(text()).toContain('Reopen · Ledgers');
    expect(text()).not.toContain('Far Shelf');
  });

  it('are every store once asked to look everywhere', async () => {
    const { fixture, text } = await open();
    const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(text()).toContain('Far Shelf');
    });
    expect(text()).toContain('Every character vault');
  });

  it('of the chat-less picker are everywhere, with no chat asked', async () => {
    const { text } = await open(null);
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    expect(text()).toContain('Every character vault');
    // An empty shelf stays folded.
    expect(text()).not.toContain('No recent documents yet.');
    expect(text()).not.toContain('The Orchard files');
    expect(server.requests.some((request) => request.url.includes('/chats/'))).toBe(false);
  });
});

describe('a choice', () => {
  it('of a blank or a recent document asks for it, and closes', async () => {
    const { host, press } = await open();
    await press('New blank document');
    await press('sums.md');
    expect(host.picked).toEqual([{}, { filePath: 'sums.md', scope: 'document_store', mountPoint: 'x' }]);
    expect(host.closed).toBe(2);
  });

  it("in a store names the store by its id, and 'New document here' the folder", async () => {
    const { host, press, browser } = await open();
    await press('The Orchard files');
    expect(document.body.textContent).toContain('Select File');
    browser().picked.emit({ relativePath: 'deep/pears.md' } as never);
    await press('Back');
    await press('Tall Shelf');
    await press('New document here');
    expect(host.picked).toEqual([
      { filePath: 'deep/pears.md', scope: 'document_store', mountPoint: 'project-store' },
      { scope: 'document_store', mountPoint: 'Tall Shelf', targetFolder: undefined },
    ]);
  });

  it('goes to another store a file also appears in, or says it is out of reach', async () => {
    const { press, browser, text, fixture } = await open();
    await press('Tall Shelf');
    browser().storeOpened.emit('nowhere');
    expect(error).toHaveBeenCalledWith("That store lies beyond this chat's reach. Tick Look everywhere to reach it.");
    browser().storeOpened.emit('general-store');
    await fixture.whenStable();
    expect(text()).toContain('General Library');
  });
});
