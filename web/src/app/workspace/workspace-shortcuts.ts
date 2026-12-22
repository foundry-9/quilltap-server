import { inject } from '@angular/core';

import { getPaneState, isSplit } from '@/lib/workspace/workspace-reducer';

import { shortcut } from './shortcut';
import { WorkspaceService } from './workspace.service';

/**
 * The workspace's keyboard shortcuts: the port of `useWorkspaceShortcuts`
 * (`components/workspace/useWorkspaceShortcuts.ts`). The chords live in the
 * registry (`lib/keyboard/shortcuts.ts`); all sit under Primary+Alt.
 *
 *  - `workspace.next-tab` / `prev-tab`: step through the focused pane's tabs (wraps)
 *  - `workspace.go-to-tab`: 1 to 9, the nth tab in the focused pane
 *  - `workspace.close-tab`: close the focused pane's active tab (guarded)
 *  - `workspace.toggle-split`: split off the active tab, or rejoin
 *
 * Call it in an injection context (the workspace host does).
 */
export function workspaceShortcuts(): void {
  const workspace = inject(WorkspaceService);

  /** The focused pane, its tab order and the index of its active tab. */
  const focused = () => {
    const state = workspace.state();
    const pane = state.focusedPane;
    const ps = getPaneState(state, pane);
    if (!ps) return null;
    const { order, activeTabId } = ps;
    return { pane, order, activeTabId, activeIndex: activeTabId ? order.indexOf(activeTabId) : -1 };
  };

  const step = (dir: 1 | -1): false | void => {
    const f = focused();
    if (!f || f.order.length < 2) return false;
    const base = f.activeIndex < 0 ? 0 : f.activeIndex;
    workspace.setActive(f.pane, f.order[(base + dir + f.order.length) % f.order.length]);
  };

  shortcut('workspace.next-tab', () => step(1));
  shortcut('workspace.prev-tab', () => step(-1));

  shortcut('workspace.go-to-tab', (_event, match) => {
    const f = focused();
    const n = typeof match === 'object' ? match.digit - 1 : -1;
    if (!f || n < 0 || n >= f.order.length) return false;
    workspace.setActive(f.pane, f.order[n]);
    return undefined;
  });

  shortcut('workspace.close-tab', () => {
    const f = focused();
    if (!f?.activeTabId) return false;
    // A person's close: the tab's close guard may save first or refuse (#222).
    void workspace.requestCloseTab(f.activeTabId);
    return undefined;
  });

  shortcut('workspace.toggle-split', () => {
    const f = focused();
    if (!f) return false;
    if (isSplit(workspace.state())) {
      workspace.unsplit();
    } else if (f.activeTabId && f.order.length >= 2) {
      // Only split off a tab when one would remain behind in this pane.
      workspace.splitTo(f.activeTabId, 'right');
    }
    return undefined;
  });
}
