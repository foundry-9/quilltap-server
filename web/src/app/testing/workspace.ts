import { signal, type Provider, type WritableSignal } from '@angular/core';

import { workspaceStorageKey } from '@/lib/workspace/workspace-persistence';

import {
  WorkspaceSession,
  type WorkspaceSessionStatus,
  type WorkspaceSessionUser,
} from '../workspace/session';

/** A session a spec steers: start it as it should be, change its signals later. */
export interface FakeSession {
  status: WritableSignal<WorkspaceSessionStatus>;
  instanceId: WritableSignal<string | null>;
  user: WritableSignal<WorkspaceSessionUser | null>;
  provider: Provider;
}

/** The instance every workspace spec runs as, unless it says otherwise. */
export const TEST_INSTANCE_ID = 'instance-under-test';

export function fakeSession(status: WorkspaceSessionStatus = 'authenticated', instanceId: string | null = TEST_INSTANCE_ID): FakeSession {
  const session = {
    status: signal(status),
    instanceId: signal(instanceId),
    user: signal<WorkspaceSessionUser | null>({ id: 'user-1', name: 'Local User' }),
  };
  return { ...session, provider: { provide: WorkspaceSession, useValue: session } };
}

/** Where the workspace keeps an instance's layout in the browser. */
export function layoutKey(instanceId: string | null = TEST_INSTANCE_ID): string {
  return workspaceStorageKey(instanceId);
}

/**
 * A saved layout as the workspace keeps it in the browser (copied from one
 * written on a scratch instance before 5.0, with its ids renamed, so it also
 * holds that a layout saved by a 4.x release still opens): four tabs in the
 * left pane, the last in front, no split.
 */
export const SAVED_LAYOUT = JSON.stringify({
  tabs: {
    home: { id: 'home', kind: 'home', title: 'Home', icon: 'sparkles' },
    'tab-aurora': { id: 'tab-aurora', kind: 'aurora', title: 'Characters · Aurora', icon: 'characters' },
    'tab-settings': { id: 'tab-settings', kind: 'settings', payload: {}, title: 'Settings · The Foundry', icon: 'settings' },
    'tab-about': { id: 'tab-about', kind: 'about', title: 'About', icon: 'info' },
  },
  panes: {
    left: { order: ['home', 'tab-aurora', 'tab-settings', 'tab-about'], activeTabId: 'tab-about' },
    right: null,
  },
  focusedPane: 'left',
  splitRatio: 0.5,
});
