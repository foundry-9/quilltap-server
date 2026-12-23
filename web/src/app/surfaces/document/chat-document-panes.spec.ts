/** A chat's documents, each in its workspace tab: the documents' half of `SalonModePanes`. */

import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OpenDocEntry } from '@/lib/ui/document-mode/document-mode';

import { clearBody } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { WorkspacePortals, WorkspaceTabRef, portalKey } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { ChatDocumentPanes } from './chat-document-panes';
import { ChatDocuments } from './chat-documents';

interface FakeTab {
  id: string;
  kind: string;
  title: string;
  payload: { chatId?: string; chatDocumentId?: string };
}

const salonTab: FakeTab = { id: 'salon-tab', kind: 'salon', title: '', payload: { chatId: 'chat-1' } };

/** As much of the workspace as the panes ask for: tabs in one pane, opened, named and closed. */
class FakeWorkspace {
  readonly state = signal({ tabs: { 'salon-tab': salonTab } as Record<string, FakeTab>, panes: { left: { order: ['salon-tab'] }, right: null }, focusedPane: 'left' });
  readonly opened: unknown[] = [];
  openTab = (kind: string, payload: FakeTab['payload'], options: unknown) => {
    const id = `tab-${payload.chatDocumentId}`;
    this.opened.push({ kind, payload, options });
    this.set({ ...this.state().tabs, [id]: { id, kind, title: '', payload } });
    return id;
  };
  closeTab = (id: string) => this.set(Object.fromEntries(Object.entries(this.state().tabs).filter(([key]) => key !== id)));
  setTabTitle = vi.fn();
  guard: (() => Promise<boolean>) | null = null;
  registerCloseGuard = (_id: string, guard: () => Promise<boolean>) => ((this.guard = guard), () => undefined);
  set(tabs: Record<string, FakeTab>): void {
    this.state.update((state) => ({ ...state, tabs }));
  }
}

const entry = (id: string, content = id): OpenDocEntry => ({
  document: { id, filePath: `${id}.txt`, scope: 'general', displayTitle: `${id}.txt`, content },
  isDirty: false,
  isSaving: false,
  inConflict: false,
  contentVersion: 1,
  attentionTop: null,
  focusRequest: null,
});

const openDocs = signal<readonly OpenDocEntry[]>([]);
let close: (id: string) => Promise<void>;
let workspace: FakeWorkspace;
let held: string | null = null;

@Component({
  selector: 'qt-salon-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatDocumentPanes],
  template: `<qt-chat-document-panes chatId="chat-1" />`,
})
class Salon {}

beforeEach(() => {
  openDocs.set([]);
  workspace = new FakeWorkspace();
  close = async (id) => openDocs.update((docs) => docs.filter((doc) => doc.document.id !== id));
  vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/settings/chat': {} }).fetchImpl);
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

async function salon() {
  configureQueryTestBed(createTestQueryClient(), [
    { provide: WorkspaceService, useValue: workspace },
    { provide: WorkspaceTabRef, useValue: { id: 'salon-tab', tab: signal(salonTab), visible: signal(true) } },
    {
      provide: ChatDocuments,
      useValue: { settleAll: async () => held, openDocs, scrollPositions: new Map(), baselineContent: () => '', registerPane: () => () => undefined, closeDocument: vi.fn((id: string) => close(id)) },
    },
  ]);
  const fixture = TestBed.createComponent(Salon);
  document.body.append(fixture.nativeElement as HTMLElement);
  await fixture.whenStable();
  const portals = TestBed.inject(WorkspacePortals);
  /** What a tab's `qt-tab-portal-host` does: say where the pane goes. */
  const host = async (id: string) => {
    const place = document.createElement('section');
    document.body.append(place);
    portals.setNode(portalKey('document', 'chat-1', id), place);
    await fixture.whenStable();
    return place;
  };
  return { fixture, host, docs: TestBed.inject(ChatDocuments) };
}

const tabIds = () => Object.keys(workspace.state().tabs);

describe('a chat with open documents', () => {
  it('opens a tab for each, opposite the chat, names it, and draws the editor there', async () => {
    const { fixture, host } = await salon();
    openDocs.set([entry('pears'), entry('plums')]);
    await fixture.whenStable();
    expect(tabIds()).toEqual(['salon-tab', 'tab-pears', 'tab-plums']);
    expect(workspace.opened[0]).toMatchObject({ kind: 'document', payload: { chatId: 'chat-1', chatDocumentId: 'pears' }, options: { parentTabId: 'salon-tab', pane: 'right' } });
    expect(workspace.setTabTitle).toHaveBeenCalledWith('tab-pears', expect.stringContaining('pears.txt'));

    const pears = await host('pears');
    const plums = await host('plums');
    expect(pears.querySelector('textarea')!.value).toBe('pears');
    expect(plums.querySelector('textarea')!.value).toBe('plums');
  });

  it('keeps the same editor when its tab moves to the other pane', async () => {
    const { fixture, host } = await salon();
    openDocs.set([entry('pears')]);
    await fixture.whenStable();
    const area = (await host('pears')).querySelector('textarea')!;
    expect((await host('pears')).querySelector('textarea')).toBe(area);
  });

  it('takes a tab the restored layout already holds, and opens no second one', async () => {
    workspace.set({ 'salon-tab': salonTab, kept: { id: 'kept', kind: 'document', title: '', payload: { chatId: 'chat-1', chatDocumentId: 'pears' } } });
    openDocs.set([entry('pears')]);
    await salon();
    expect(workspace.opened).toEqual([]);
    expect(workspace.setTabTitle).toHaveBeenCalledWith('kept', expect.any(String));
  });

  it('closes the tab with the document, and the document with the tab', async () => {
    const { fixture, docs } = await salon();
    openDocs.set([entry('pears'), entry('plums')]);
    await fixture.whenStable();
    openDocs.set([entry('plums')]);
    await fixture.whenStable();
    expect(tabIds()).toEqual(['salon-tab', 'tab-plums']);
    expect(docs.closeDocument).not.toHaveBeenCalled();
    workspace.closeTab('tab-plums');
    await fixture.whenStable();
    expect(docs.closeDocument).toHaveBeenCalledExactlyOnceWith('plums');
    expect(workspace.opened).toHaveLength(2);
  });

  it("holds the chat's tab over a document held open, and brings that one forward", async () => {
    const { fixture } = await salon();
    openDocs.set([entry('pears')]);
    await fixture.whenStable();
    expect(await workspace.guard!()).toBe(true);
    held = 'pears';
    expect(await workspace.guard!()).toBe(false);
    held = null;
    expect(workspace.opened.at(-1)).toMatchObject({ kind: 'document', payload: { chatId: 'chat-1', chatDocumentId: 'pears' } });
  });

  it('gives a document its tab back when the store refuses its unsaved text', async () => {
    let settle!: () => void;
    close = () => new Promise((resolve) => (settle = resolve));
    const { fixture } = await salon();
    openDocs.set([entry('pears')]);
    await fixture.whenStable();
    workspace.closeTab('tab-pears');
    await fixture.whenStable();
    expect(tabIds()).toEqual(['salon-tab']);
    settle();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(tabIds()).toEqual(['salon-tab', 'tab-pears']);
    });
  });
});
