import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { clearBody, mount, pressKey } from '../testing/dom';
import { fakeSession } from '../testing/workspace';
import { workspaceShortcuts } from './workspace-shortcuts';
import { WorkspaceService } from './workspace.service';

@Component({ selector: 'qt-test-keys', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Keys {
  readonly workspace = inject(WorkspaceService);
  constructor() {
    workspaceShortcuts();
  }
}

/** A chord with Primary and Alt held (jsdom is not a Mac: Primary is Ctrl). */
const chord = (code: string) => pressKey(code, document.body, { code, ctrlKey: true, altKey: true });

describe('workspaceShortcuts', () => {
  let workspace: WorkspaceService;

  beforeEach(() => {
    localStorage.clear();
    workspace = mount(Keys, [fakeSession().provider]).fixture.componentInstance.workspace;
  });

  afterEach(() => {
    clearBody();
    localStorage.clear();
  });

  const front = () => {
    const state = workspace.state();
    const pane = state.focusedPane === 'right' && state.panes.right ? state.panes.right : state.panes.left;
    return pane.activeTabId ? state.tabs[pane.activeTabId]?.kind : null;
  };

  it('steps to the next and previous tab of the focused pane, wrapping', () => {
    workspace.openTab('aurora');
    workspace.openTab('about');
    expect(front()).toBe('about');
    expect(chord('BracketRight').defaultPrevented).toBe(true);
    expect(front()).toBe('home');
    chord('BracketLeft');
    expect(front()).toBe('about');
    chord('BracketLeft');
    expect(front()).toBe('aurora');
  });

  it('leaves the key alone when there is no other tab to step to', () => {
    expect(chord('BracketRight').defaultPrevented).toBe(false);
    expect(front()).toBe('home');
  });

  it('goes to a tab by its number, and ignores a number past the last tab', () => {
    workspace.openTab('aurora');
    workspace.openTab('about');
    chord('Digit2');
    expect(front()).toBe('aurora');
    expect(chord('Digit7').defaultPrevented).toBe(false);
    expect(front()).toBe('aurora');
  });

  it('closes the active tab as a person would, asking its guard', async () => {
    const about = workspace.openTab('about');
    const guard = vi.fn(async () => false);
    workspace.registerCloseGuard(about, guard);
    chord('KeyW');
    await Promise.resolve();
    await Promise.resolve();
    expect(guard).toHaveBeenCalledTimes(1);
    expect(workspace.state().tabs[about]).toBeDefined();

    workspace.openTab('profile');
    chord('KeyW');
    await Promise.resolve();
    await Promise.resolve();
    expect(Object.values(workspace.state().tabs).map((tab) => tab.kind)).toEqual(['home', 'about']);
  });

  it('splits the active tab off to the right, and joins the panes again', () => {
    chord('Backslash');
    expect(workspace.state().panes.right).toBeNull(); // one tab: nothing would stay behind
    const about = workspace.openTab('about');
    chord('Backslash');
    expect(workspace.state().panes.right?.order).toEqual([about]);
    chord('Backslash');
    expect(workspace.state().panes.right).toBeNull();
    expect(workspace.state().panes.left.order).toContain(about);
  });
});
