import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { browserTitle } from '@/lib/workspace/tab-meta';
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer';

import { clearBody } from '../testing/dom';
import { DocumentTitleService } from './document-title.service';
import { WorkspaceSession } from './session';
import { WorkspaceService } from './workspace.service';

const SESSION = {
  provide: WorkspaceSession,
  useValue: { status: signal('authenticated'), instanceId: signal('test-instance'), user: signal({ id: 'u1', name: 'Test' }) },
};

describe('DocumentTitleService', () => {
  let workspace: WorkspaceService;

  beforeEach(() => {
    document.title = 'What the page was called';
    TestBed.configureTestingModule({ providers: [SESSION, DocumentTitleService] });
    workspace = TestBed.inject(WorkspaceService);
  });

  afterEach(() => {
    clearBody();
    window.localStorage.clear();
    document.title = '';
  });

  const start = () => {
    TestBed.inject(DocumentTitleService);
    TestBed.tick();
  };

  it('writes nothing until the workspace asks for it', () => {
    TestBed.tick();
    expect(document.title).toBe('What the page was called');
  });

  it('is just the app’s name on the Home tab', () => {
    start();
    expect(document.title).toBe('Quilltap');
  });

  it('leads with the title of the tab in front', () => {
    start();
    workspace.openTab('files');
    TestBed.tick();
    expect(document.title).toBe('Files — Quilltap');
    expect(document.title).toBe(browserTitle(focusedActiveTab(workspace.state())));
  });

  it('follows a tab that is renamed by its view', () => {
    start();
    const id = workspace.openTab('salon', { chatId: 'c-1' });
    workspace.setTabTitle(id, 'The Brass Orchard');
    TestBed.tick();
    expect(document.title).toBe('The Brass Orchard — Quilltap');
  });

  it('follows the tab in front as tabs are switched and closed', () => {
    start();
    const files = workspace.openTab('files');
    const chat = workspace.openTab('salon', { chatId: 'c-1' });
    workspace.setTabTitle(chat, 'The Brass Orchard');
    TestBed.tick();
    expect(document.title).toBe('The Brass Orchard — Quilltap');

    workspace.setActive('left', files);
    TestBed.tick();
    expect(document.title).toBe('Files — Quilltap');

    workspace.closeTab(files);
    workspace.setActive('left', 'home');
    TestBed.tick();
    expect(document.title).toBe('Quilltap');
  });

  it('names the focused pane’s tab when the workspace is split', () => {
    start();
    const files = workspace.openTab('files');
    workspace.splitTo(files, 'right');
    workspace.setFocusedPane('left');
    TestBed.tick();
    expect(document.title).toBe('Quilltap');

    workspace.setFocusedPane('right');
    TestBed.tick();
    expect(document.title).toBe('Files — Quilltap');
  });

  it('does not let a tab that is not in front keep the title', () => {
    start();
    const chat = workspace.openTab('salon', { chatId: 'c-1' });
    workspace.openTab('files');
    workspace.setTabTitle(chat, 'A chat left behind');
    TestBed.tick();
    expect(document.title).toBe('Files — Quilltap');
  });

  it('puts back the title it found when the workspace goes', () => {
    start();
    workspace.openTab('files');
    TestBed.tick();
    expect(document.title).toBe('Files — Quilltap');

    TestBed.resetTestingModule();
    expect(document.title).toBe('What the page was called');
  });
});
