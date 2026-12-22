import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import type { DocumentSearchResultItem } from '@/lib/schemas/search.types';
import { standaloneDocKey, type WorkspaceState } from '@/lib/workspace/types';
import { createInitialState, workspaceReducer } from '@/lib/workspace/workspace-reducer';

import { ToastService } from '../../ui/toast.service';
import { notPortedSentence } from '../doors';
import { WorkspaceService } from '../workspace.service';
import {
  DocumentInChatDoor,
  activeSalonOf,
  injectOpenDocumentFromSearch,
  isModifiedClick,
} from './open-document-from-search';

const DOCUMENT: DocumentSearchResultItem = {
  id: 'link-1',
  type: 'documents',
  name: 'Harbour notes.md',
  matchedField: 'name',
  matchedValue: 'Harbour notes.md',
  snippet: 'The harbour at dusk',
  url: '/workspace?open=document-standalone&scope=document_store&mountPoint=store-1&path=notes%2FHarbour%20notes.md',
  matchPriority: 1,
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  mountPointId: 'store-1',
  mountPointName: 'Field notes',
  storeType: 'documents',
  relativePath: 'notes/Harbour notes.md',
};

const HOME = createInitialState('home');

function withSalonInFront(chatId: string): WorkspaceState {
  return workspaceReducer(HOME, { type: 'OPEN_TAB', id: 'salon-tab', kind: 'salon', payload: { chatId } });
}

function click(init: MouseEventInit = {}): MouseEvent {
  return new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
}

describe('isModifiedClick', () => {
  it('is false for a plain left click and true for any modifier or other button', () => {
    expect(isModifiedClick(click())).toBe(false);
    expect(isModifiedClick(click({ metaKey: true }))).toBe(true);
    expect(isModifiedClick(click({ ctrlKey: true }))).toBe(true);
    expect(isModifiedClick(click({ shiftKey: true }))).toBe(true);
    expect(isModifiedClick(click({ altKey: true }))).toBe(true);
    expect(isModifiedClick(click({ button: 1 }))).toBe(true);
  });
});

describe('activeSalonOf', () => {
  it('names the chat of a Salon tab in front', () => {
    expect(activeSalonOf(withSalonInFront('chat-9'))).toEqual({ chatId: 'chat-9', tabId: 'salon-tab' });
  });

  it('is null when the tab in front is not a Salon, or its chat is unnamed', () => {
    expect(activeSalonOf(HOME)).toBeNull();
    expect(activeSalonOf(withSalonInFront(''))).toBeNull();
  });

  it('follows focus: a Salon behind another tab does not count', () => {
    const behind = workspaceReducer(withSalonInFront('chat-9'), { type: 'OPEN_TAB', id: 'settings-tab', kind: 'settings' });
    expect(activeSalonOf(behind)).toBeNull();
  });
});

describe('injectOpenDocumentFromSearch', () => {
  const state = signal<WorkspaceState>(HOME);
  const openTab = vi.fn(() => 'tab-1');
  const toasts = { error: vi.fn(), info: vi.fn() };
  let inChat: { open: ReturnType<typeof vi.fn> };

  const handler = (withDoor: boolean) => {
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceService, useValue: { state, openTab } },
        { provide: ToastService, useValue: toasts },
        ...(withDoor ? [{ provide: DocumentInChatDoor, useValue: inChat }] : []),
      ],
    });
    return TestBed.runInInjectionContext(() => injectOpenDocumentFromSearch());
  };

  beforeEach(() => {
    state.set(HOME);
    openTab.mockClear();
    toasts.error.mockClear();
    toasts.info.mockClear();
    inChat = { open: vi.fn(() => Promise.resolve()) };
  });

  afterEach(() => TestBed.resetTestingModule());

  it('leaves a modified click to the browser', () => {
    const open = handler(true);
    const event = click({ metaKey: true });
    open(DOCUMENT, event);
    expect(event.defaultPrevented).toBe(false);
    expect(openTab).not.toHaveBeenCalled();
    expect(inChat.open).not.toHaveBeenCalled();
  });

  it('opens a standalone document tab when no Salon is in front', () => {
    const open = handler(true);
    const event = click();
    open(DOCUMENT, event);
    expect(event.defaultPrevented).toBe(true);
    expect(inChat.open).not.toHaveBeenCalled();
    expect(openTab).toHaveBeenCalledWith(
      'document-standalone',
      {
        docKey: standaloneDocKey('document_store', 'store-1', 'notes/Harbour notes.md'),
        scope: 'document_store',
        mountPoint: 'store-1',
        filePath: 'notes/Harbour notes.md',
        displayTitle: 'Harbour notes.md',
      },
      { title: 'Harbour notes.md' },
    );
  });

  it('opens the document in the chat when a Salon is in front', () => {
    state.set(withSalonInFront('chat-9'));
    const open = handler(true);
    const event = click();
    open(DOCUMENT, event);
    expect(event.defaultPrevented).toBe(true);
    expect(openTab).not.toHaveBeenCalled();
    expect(inChat.open).toHaveBeenCalledWith(
      'chat-9',
      { filePath: 'notes/Harbour notes.md', scope: 'document_store', mountPoint: 'store-1', mode: 'split' },
      { openTab, parentTabId: 'salon-tab' },
    );
  });

  it('reads the tab in front at the click, not when the handler was made', () => {
    const open = handler(true);
    state.set(withSalonInFront('chat-4'));
    open(DOCUMENT, click());
    expect(inChat.open).toHaveBeenCalledTimes(1);
    expect(inChat.open.mock.calls[0][0]).toBe('chat-4');
  });

  it('says why when the in-chat open is refused', async () => {
    state.set(withSalonInFront('chat-9'));
    inChat.open.mockImplementation(() => Promise.reject(new Error('That store is closed for the night.')));
    handler(true)(DOCUMENT, click());
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('That store is closed for the night.'));
  });

  it('falls back to its own words when the refusal carries none', async () => {
    state.set(withSalonInFront('chat-9'));
    inChat.open.mockImplementation(() => Promise.reject(null));
    handler(true)(DOCUMENT, click());
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Failed to open document'));
  });

  it('says the in-chat open is not ported while no lane provides it, and opens nothing', () => {
    state.set(withSalonInFront('chat-9'));
    const event = click();
    handler(false)(DOCUMENT, event);
    expect(event.defaultPrevented).toBe(true);
    expect(openTab).not.toHaveBeenCalled();
    expect(toasts.info).toHaveBeenCalledWith(notPortedSentence('Opening a document in a chat'));
  });
});
