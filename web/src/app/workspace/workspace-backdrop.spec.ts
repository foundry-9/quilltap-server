import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { arbitrateBackdrop } from '@/lib/workspace/backdrop';
import type { WorkspaceTab } from '@/lib/workspace/types';

import { clearBody } from '../testing/dom';
import { WorkspaceSession } from './session';
import { WorkspaceBackdrop, WorkspaceBackdropRegistry, reportWorkspaceBackdrop } from './workspace-backdrop';
import { WorkspaceTabRef } from './workspace-tab';
import { WorkspaceService } from './workspace.service';

const SESSION = {
  provide: WorkspaceSession,
  useValue: { status: signal('authenticated'), instanceId: signal('test-instance'), user: signal({ id: 'u1', name: 'Test' }) },
};

/** What a view in a tab injects. */
function tabRef(id: string): WorkspaceTabRef {
  const tab: WorkspaceTab = { id, kind: 'salon', title: 'A chat' };
  return { id, tab: signal(tab), visible: signal(true) };
}

const url = signal<string | null>(null);
const isSalon = signal(false);

/** A view that reports its background, as the Salon and the story pages do. */
@Component({ selector: 'qt-test-reporting-view', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class ReportingView {
  constructor() {
    reportWorkspaceBackdrop(url, isSalon);
  }
}

/** Controls the answer of `matchMedia` for the narrow breakpoint. */
function installMatchMedia(narrow: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({ matches: narrow, media: query, addEventListener: () => {}, removeEventListener: () => {} })),
  );
}

afterEach(() => {
  clearBody();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  url.set(null);
  isSalon.set(false);
});

describe('WorkspaceBackdropRegistry', () => {
  let registry: WorkspaceBackdropRegistry;

  beforeEach(() => {
    registry = TestBed.inject(WorkspaceBackdropRegistry);
  });

  it('starts with nothing reported', () => {
    expect(registry.entries()).toEqual({});
  });

  it('keeps one entry per tab, the latest report winning', () => {
    registry.report('tab-a', { url: '/pictures/harbour.webp', isSalon: true });
    registry.report('tab-b', { url: '/pictures/attic.webp', isSalon: false });
    registry.report('tab-a', { url: '/pictures/quay.webp', isSalon: true });
    expect(registry.entries()).toEqual({
      'tab-a': { url: '/pictures/quay.webp', isSalon: true },
      'tab-b': { url: '/pictures/attic.webp', isSalon: false },
    });
  });

  it('keeps the same value when a tab reports what it already reported', () => {
    registry.report('tab-a', { url: '/pictures/harbour.webp', isSalon: true });
    const before = registry.entries();
    registry.report('tab-a', { url: '/pictures/harbour.webp', isSalon: true });
    expect(registry.entries()).toBe(before);

    registry.report('tab-a', { url: '/pictures/harbour.webp', isSalon: false });
    expect(registry.entries()).not.toBe(before);
  });

  it('forgets a tab that is cleared, and shrugs at one it never held', () => {
    registry.report('tab-a', { url: '/pictures/harbour.webp', isSalon: true });
    const before = registry.entries();
    registry.clear('tab-z');
    expect(registry.entries()).toBe(before);

    registry.clear('tab-a');
    expect(registry.entries()).toEqual({});
  });
});

describe('reportWorkspaceBackdrop', () => {
  let registry: WorkspaceBackdropRegistry;
  let fixture: ComponentFixture<ReportingView>;

  const start = (inTab = true) => {
    TestBed.configureTestingModule({
      providers: inTab ? [{ provide: WorkspaceTabRef, useValue: tabRef('tab-a') }] : [],
    });
    registry = TestBed.inject(WorkspaceBackdropRegistry);
    fixture = TestBed.createComponent(ReportingView);
    fixture.detectChanges();
  };

  it('reports the view’s background under its tab', () => {
    url.set('/pictures/harbour.webp');
    isSalon.set(true);
    start();
    expect(registry.entries()).toEqual({ 'tab-a': { url: '/pictures/harbour.webp', isSalon: true } });
  });

  it('follows the background as it changes', () => {
    url.set('/pictures/harbour.webp');
    start();
    url.set('/pictures/quay.webp');
    isSalon.set(true);
    fixture.detectChanges();
    expect(registry.entries()).toEqual({ 'tab-a': { url: '/pictures/quay.webp', isSalon: true } });
  });

  it('reports nothing while the view has no background, and withdraws one that goes', () => {
    start();
    expect(registry.entries()).toEqual({});

    url.set('/pictures/harbour.webp');
    fixture.detectChanges();
    expect(registry.entries()['tab-a']).toBeDefined();

    url.set(null);
    fixture.detectChanges();
    expect(registry.entries()).toEqual({});
  });

  it('withdraws the background when the view is destroyed', () => {
    url.set('/pictures/harbour.webp');
    start();
    expect(registry.entries()['tab-a']).toBeDefined();
    fixture.destroy();
    expect(registry.entries()).toEqual({});
  });

  it('does nothing outside the workspace', () => {
    url.set('/pictures/harbour.webp');
    start(false);
    expect(registry.entries()).toEqual({});
  });
});

describe('qt-workspace-backdrop', () => {
  let fixture: ComponentFixture<WorkspaceBackdrop>;
  let workspace: WorkspaceService;
  let registry: WorkspaceBackdropRegistry;

  const backdrop = () => document.querySelector<HTMLElement>('.qt-workspace-backdrop');
  const layers = () => [...document.querySelectorAll<HTMLElement>('.qt-workspace-backdrop-layer')];
  const side = (layer: HTMLElement) =>
    layer.classList.contains('qt-workspace-backdrop-left')
      ? 'left'
      : layer.classList.contains('qt-workspace-backdrop-right')
        ? 'right'
        : 'full';
  /** What is painted, as `side: url(…)` (jsdom writes the address back quoted). */
  const painted = () => layers().map((layer) => `${side(layer)}: ${layer.style.backgroundImage.replace(/["']/g, '')}`);
  const render = () => fixture.detectChanges();

  const start = (narrow = false) => {
    installMatchMedia(narrow);
    TestBed.configureTestingModule({ providers: [SESSION] });
    workspace = TestBed.inject(WorkspaceService);
    registry = TestBed.inject(WorkspaceBackdropRegistry);
    fixture = TestBed.createComponent(WorkspaceBackdrop);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    render();
  };

  /** Home on the left, a chat on the right. */
  const split = () => {
    workspace.dispatch({ type: 'OPEN_TAB', id: 'chat', kind: 'salon', payload: { chatId: 'c-1' } });
    workspace.splitTo('chat', 'right');
  };

  it('paints nothing while no view in front has a background', () => {
    start();
    expect(backdrop()).toBeNull();

    // A tab that is not in front does not count.
    registry.report('elsewhere', { url: '/pictures/attic.webp', isSalon: false });
    render();
    expect(backdrop()).toBeNull();
  });

  it('fills the screen with the active tab’s background, hidden from assistive technology', () => {
    start();
    registry.report('home', { url: '/pictures/harbour.webp', isSalon: false });
    render();
    expect(backdrop()?.getAttribute('aria-hidden')).toBe('true');
    expect(painted()).toEqual(['full: url(/pictures/harbour.webp)']);
  });

  it('paints each pane’s own background when split, and tells the CSS where the divider is', () => {
    start();
    split();
    registry.report('home', { url: '/pictures/harbour.webp', isSalon: false });
    registry.report('chat', { url: '/pictures/attic.webp', isSalon: false });
    workspace.setSplitRatio(0.3);
    render();
    expect(painted().sort()).toEqual(['left: url(/pictures/harbour.webp)', 'right: url(/pictures/attic.webp)']);
    expect(backdrop()?.style.getPropertyValue('--qt-split')).toBe('30%');
  });

  it('paints one side alone when only that pane has a background', () => {
    start();
    split();
    registry.report('chat', { url: '/pictures/attic.webp', isSalon: false });
    render();
    expect(painted()).toEqual(['right: url(/pictures/attic.webp)']);
  });

  it('lets a conversation with a background fill the screen over a split', () => {
    start();
    split();
    registry.report('home', { url: '/pictures/harbour.webp', isSalon: false });
    registry.report('chat', { url: '/pictures/attic.webp', isSalon: true });
    render();
    expect(painted()).toEqual(['full: url(/pictures/attic.webp)']);
  });

  it('is unsplit on a narrow viewport, where one pane shows at a time', () => {
    start(true);
    split();
    registry.report('home', { url: '/pictures/harbour.webp', isSalon: false });
    registry.report('chat', { url: '/pictures/attic.webp', isSalon: false });
    workspace.setFocusedPane('right');
    render();
    expect(painted()).toEqual(['full: url(/pictures/attic.webp)']);

    workspace.setFocusedPane('left');
    render();
    expect(painted()).toEqual(['full: url(/pictures/harbour.webp)']);
  });

  it('paints what arbitrateBackdrop chooses for the layout and the reports', () => {
    start();
    split();
    registry.report('home', { url: '/pictures/harbour.webp', isSalon: true });
    registry.report('chat', { url: '/pictures/attic.webp', isSalon: true });
    workspace.setFocusedPane('right');
    render();
    const choice = arbitrateBackdrop(workspace.state(), registry.entries(), false);
    expect(choice).toEqual({ fullUrl: '/pictures/attic.webp', leftUrl: null, rightUrl: null });
    expect(painted()).toEqual([`full: url(${choice.fullUrl})`]);
  });

  it('takes the picture away when its view withdraws it', () => {
    start();
    registry.report('home', { url: '/pictures/harbour.webp', isSalon: false });
    render();
    expect(layers()).toHaveLength(1);
    registry.clear('home');
    render();
    expect(backdrop()).toBeNull();
  });
});
