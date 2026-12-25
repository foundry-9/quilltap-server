import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, inject, signal, viewChild } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import type { ConversationSearchSource } from '@/lib/chat/conversation-search';
import type { WorkspaceTab } from '@/lib/workspace/types';

import { clearBody } from '../testing/dom';
import { DialogLayerService } from '../ui/dialog-layer';
import { WorkspaceSession } from './session';
import { PageToolbar, TabPageToolbar, TabToolbarLeft, TabToolbarRight, WorkspaceToolbar } from './tab-toolbar';
import { WorkspaceTabRef } from './workspace-tab';
import { WorkspaceService } from './workspace.service';

const SESSION = {
  provide: WorkspaceSession,
  useValue: { status: signal('authenticated'), instanceId: signal('test-instance'), user: signal({ id: 'u1', name: 'Test' }) },
};

/** What `qt-tab-view` provides beneath it, for the tab `id`. */
function tabProviders(id: string) {
  const tab: WorkspaceTab = { id, kind: 'salon', title: id };
  return [
    { provide: WorkspaceTabRef, useValue: { id, tab: signal(tab), visible: signal(true) } },
    { provide: PageToolbar, useClass: TabPageToolbar },
  ];
}

const showLeft = signal(true);

/** A view in the tab `tab-a`: its toolbar content comes from two templates. */
@Component({
  selector: 'qt-test-view-a',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabToolbarLeft, TabToolbarRight],
  providers: tabProviders('tab-a'),
  template: `
    @if (showLeft()) {
      <ng-template qtTabToolbarLeft><a href="/prospero/p-1">The Orchard Papers</a></ng-template>
    }
    <ng-template qtTabToolbarRight><span>1,204 tokens</span></ng-template>
  `,
})
class ViewA {
  protected readonly showLeft = showLeft;
}

/** A view in the tab `tab-b`: it places its content by hand. */
@Component({
  selector: 'qt-test-view-b',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: tabProviders('tab-b'),
  template: `<ng-template #actions><button type="button">Regenerate</button></ng-template>`,
})
class ViewB {
  readonly toolbar = inject(PageToolbar);
  readonly actions = viewChild.required<TemplateRef<unknown>>('actions');
}

/** A view outside any tab, with the directives in its template. */
@Component({
  selector: 'qt-test-stray-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabToolbarLeft, TabToolbarRight],
  template: `
    <ng-template qtTabToolbarLeft>Left</ng-template>
    <ng-template qtTabToolbarRight>Right</ng-template>
  `,
})
class StrayView {}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, ViewA, ViewB, StrayView],
  template: `
    <div data-testid="left">
      @if (toolbar.left(); as left) {
        <ng-container *ngTemplateOutlet="left" />
      }
    </div>
    <div data-testid="right">
      @if (toolbar.right(); as right) {
        <ng-container *ngTemplateOutlet="right" />
      }
    </div>
    @if (showA()) {
      <qt-test-view-a />
    }
    @if (showB()) {
      <qt-test-view-b />
    }
    <qt-test-stray-view />
  `,
})
class Host {
  protected readonly toolbar = inject(WorkspaceToolbar);
  readonly showA = signal(true);
  readonly showB = signal(true);
  readonly viewB = viewChild(ViewB);
}

function searchSource(chatId: string): ConversationSearchSource {
  return { chatId, search: () => ({ matches: [], total: 0 }), reveal: () => {}, setHighlight: () => {} };
}

describe('the page toolbar’s content, tab by tab', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let workspace: WorkspaceService;
  let toolbar: WorkspaceToolbar;

  const left = () => (document.querySelector('[data-testid="left"]') as HTMLElement).textContent?.trim();
  const right = () => (document.querySelector('[data-testid="right"]') as HTMLElement).textContent?.trim();
  const render = () => {
    fixture.detectChanges();
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [SESSION] });
    workspace = TestBed.inject(WorkspaceService);
    toolbar = TestBed.inject(WorkspaceToolbar);
    // Home, then two chats; `tab-b` ends in front.
    workspace.dispatch({ type: 'OPEN_TAB', id: 'tab-a', kind: 'salon', payload: { chatId: 'c-a' } });
    workspace.dispatch({ type: 'OPEN_TAB', id: 'tab-b', kind: 'salon', payload: { chatId: 'c-b' } });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    render();
  });

  afterEach(() => {
    clearBody();
    window.localStorage.clear();
    showLeft.set(true);
  });

  it('shows nothing for a tab in front that has placed nothing', () => {
    expect(toolbar.left()).toBeNull();
    expect(toolbar.right()).toBeNull();
    expect(toolbar.conversationSearch()).toBeNull();
    expect(left()).toBe('');
    expect(right()).toBe('');
  });

  it('shows the content of the tab in front, and only that tab’s', () => {
    workspace.setActive('left', 'tab-a');
    render();
    expect(left()).toBe('The Orchard Papers');
    expect(right()).toBe('1,204 tokens');

    workspace.setActive('left', 'home');
    render();
    expect(left()).toBe('');
    expect(right()).toBe('');
  });

  it('keeps each tab’s content apart', () => {
    const viewB = host.viewB() as ViewB;
    viewB.toolbar.setRightContent(viewB.actions());
    render();
    expect(right()).toBe('Regenerate');
    expect(left()).toBe('');

    workspace.setActive('left', 'tab-a');
    render();
    expect(right()).toBe('1,204 tokens');
    expect(left()).toBe('The Orchard Papers');

    workspace.setActive('left', 'tab-b');
    render();
    expect(right()).toBe('Regenerate');
  });

  it('follows the focused pane when the workspace is split', () => {
    const viewB = host.viewB() as ViewB;
    viewB.toolbar.setLeftContent(viewB.actions());
    workspace.splitTo('tab-b', 'right');
    workspace.setActive('left', 'tab-a');
    render();
    expect(left()).toBe('The Orchard Papers');

    workspace.setFocusedPane('right');
    render();
    expect(left()).toBe('Regenerate');
  });

  it('takes content away when a view sets it to null', () => {
    const viewB = host.viewB() as ViewB;
    viewB.toolbar.setLeftContent(viewB.actions());
    viewB.toolbar.setRightContent(viewB.actions());
    render();
    expect(left()).toBe('Regenerate');

    viewB.toolbar.setLeftContent(null);
    render();
    expect(left()).toBe('');
    expect(right()).toBe('Regenerate');
  });

  it('places a template for as long as it exists', () => {
    workspace.setActive('left', 'tab-a');
    render();
    expect(left()).toBe('The Orchard Papers');

    showLeft.set(false);
    render();
    expect(left()).toBe('');
    expect(right()).toBe('1,204 tokens');

    showLeft.set(true);
    render();
    expect(left()).toBe('The Orchard Papers');
  });

  it('carries the conversation search of the tab in front', () => {
    const source = searchSource('c-b');
    (host.viewB() as ViewB).toolbar.setConversationSearch(source);
    expect(toolbar.conversationSearch()).toBe(source);

    workspace.setActive('left', 'tab-a');
    expect(toolbar.conversationSearch()).toBeNull();

    workspace.setActive('left', 'tab-b');
    (host.viewB() as ViewB).toolbar.setConversationSearch(null);
    expect(toolbar.conversationSearch()).toBeNull();
  });

  it('clears a tab’s content when its view is destroyed', () => {
    workspace.setActive('left', 'tab-a');
    render();
    expect(right()).toBe('1,204 tokens');

    host.showA.set(false);
    render();
    expect(toolbar.left()).toBeNull();
    expect(toolbar.right()).toBeNull();
    expect(left()).toBe('');
    expect(right()).toBe('');
  });

  it('places nothing for a template outside any tab', () => {
    // The stray view is drawn with the others; neither side ever shows it.
    for (const id of ['home', 'tab-a', 'tab-b']) {
      workspace.setActive('left', id);
      render();
      expect(left()).not.toBe('Left');
      expect(right()).not.toBe('Right');
    }
  });

  describe('covered', () => {
    let dialogs: DialogLayerService;

    beforeEach(() => {
      dialogs = TestBed.inject(DialogLayerService);
    });

    it('is false while no dialog is open', () => {
      expect(toolbar.covered()).toBe(false);
    });

    it('is true while a dialog is over the pane in front, and false again when it closes', () => {
      dialogs.setPaneOpen('left', true);
      expect(toolbar.covered()).toBe(true);
      dialogs.setPaneOpen('left', false);
      expect(toolbar.covered()).toBe(false);
    });

    it('asks only about the focused pane', () => {
      workspace.splitTo('tab-b', 'right');
      workspace.setFocusedPane('left');
      dialogs.setPaneOpen('right', true);
      expect(toolbar.covered()).toBe(false);

      workspace.setFocusedPane('right');
      expect(toolbar.covered()).toBe(true);
    });
  });
});

describe('WorkspaceToolbar', () => {
  let workspace: WorkspaceService;
  let toolbar: WorkspaceToolbar;
  /** Any two distinct templates will do: the registry only keeps them. */
  const first = {} as TemplateRef<unknown>;
  const second = {} as TemplateRef<unknown>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [SESSION] });
    workspace = TestBed.inject(WorkspaceService);
    toolbar = TestBed.inject(WorkspaceToolbar);
  });

  afterEach(() => {
    clearBody();
    window.localStorage.clear();
  });

  it('keeps a slot per tab and side, and shows the front tab’s', () => {
    toolbar.setSlot('home', 'left', first);
    toolbar.setSlot('elsewhere', 'left', second);
    toolbar.setSlot('home', 'right', second);
    expect(toolbar.left()).toBe(first);
    expect(toolbar.right()).toBe(second);
  });

  it('holds content placed before its tab comes to the front', () => {
    toolbar.setSlot('tab-x', 'right', first);
    expect(toolbar.right()).toBeNull();
    workspace.dispatch({ type: 'OPEN_TAB', id: 'tab-x', kind: 'files' });
    expect(toolbar.right()).toBe(first);
  });

  it('forgets a cleared tab, both sides, and shrugs at a tab it never held', () => {
    toolbar.setSlot('home', 'left', first);
    toolbar.setSlot('home', 'right', second);
    toolbar.clearTab('never-there');
    expect(toolbar.left()).toBe(first);

    toolbar.clearTab('home');
    expect(toolbar.left()).toBeNull();
    expect(toolbar.right()).toBeNull();
  });
});
