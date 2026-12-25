import { TestBed } from '@angular/core/testing';

import { clearBody } from '../../testing/dom';
import { DialogLayerService } from '../../ui/dialog-layer';
import { NewChatDoor } from '../../workspace/doors';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { NewChatDialogs, injectNewChatDialog } from './new-chat-dialogs';
import { toFormOptions } from './new-chat-request';
import { MINA, ODILE, WREN, newChatBed } from './testing';

const dialogs = () => document.querySelectorAll<HTMLElement>('[role="dialog"]');
const heading = () => dialogs()[0]?.querySelector('h2.qt-dialog-title')?.textContent;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('toFormOptions', () => {
  it('seeds one character, except in a continuation, which brings its cast', () => {
    expect(toFormOptions({ characterId: 'a', characterName: 'A', projectId: 'p', autonomous: true })).toEqual({
      projectId: 'p',
      initialCharacterId: 'a',
      initialAutonomous: true,
    });
    expect(toFormOptions({ characterId: 'a', continuationFromChatId: 'c' }).initialCharacterId).toBeUndefined();
    expect(toFormOptions({ characterId: '' }).initialCharacterId).toBeUndefined();
  });
});

describe('NewChatDialogs', () => {
  it('opens one dialog, keeps it when asked again, and leaves nothing behind when closed', async () => {
    newChatBed();
    const service = TestBed.inject(NewChatDialogs);
    service.open({ characterId: ODILE.id, characterName: ODILE.name });
    service.open({ characterId: ODILE.id, characterName: ODILE.name });
    await vi.waitFor(() => expect(dialogs()).toHaveLength(1));
    await vi.waitFor(() => {
      TestBed.tick();
      // The only persona joins, so there are two to name by number.
      expect(heading()).toBe('Start Chat (2 characters)');
      expect(dialogs()[0]?.textContent).toContain(`Chatting as ${WREN.name}`);
    });
    service.open({ projectId: 'p2' });
    TestBed.tick();
    expect(dialogs()).toHaveLength(1);
    expect(heading()).toBe('Start Chat (2 characters)');

    service.close();
    expect(dialogs()).toHaveLength(0);
    expect(document.body.children).toHaveLength(0);
  });

  it('through the shell’s door, names the character it was asked about', async () => {
    newChatBed({}, { characters: [ODILE, WREN, MINA] }, { providers: [{ provide: NewChatDoor, useExisting: NewChatDialogs }] });
    TestBed.inject(NewChatDoor).open({ characterId: ODILE.id, characterName: ODILE.name });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(heading()).toBe(`Start Chat with ${ODILE.name}`);
    });
    TestBed.inject(NewChatDialogs).close();
  });

  it('does not appear when it is put away before it has arrived', async () => {
    newChatBed();
    const service = TestBed.inject(NewChatDialogs);
    service.open();
    service.close();
    await import('./new-chat-modal');
    await Promise.resolve();
    expect(dialogs()).toHaveLength(0);
  });

  it('follows the tab it was asked from, and opens in the focused pane otherwise', () => {
    newChatBed({}, {}, { providers: [{ provide: WorkspaceTabRef, useValue: { id: 'tab-7' } }] });
    const layer = TestBed.inject(DialogLayerService);
    const pane = document.createElement('div');
    layer.registerHost('left', pane);
    layer.registerHost('right', pane);
    layer.setLayout({ focusedPane: 'left', paneOfTab: (id) => (id === 'tab-7' ? 'right' : null), tabShown: () => true, paneShown: () => true });
    const service = TestBed.inject(NewChatDialogs);
    TestBed.runInInjectionContext(() => injectNewChatDialog())({});
    expect(service.origin()).toEqual({ tabId: 'tab-7', pane: 'right' });
    service.open();
    expect(service.origin()).toEqual({ tabId: null, pane: 'left' });
    service.close();
  });
});
