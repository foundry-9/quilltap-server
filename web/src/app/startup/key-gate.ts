import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';

import type { CharacterListResponse } from '@/lib/api/contract/responses/characters';
import { apiFetch } from '@/lib/query/fetcher';

import { injectUnlockStateReader, isInstanceReadyState } from '../data/instance-ready';
import { PageNavigator, isUnlockPath } from './page-navigator';

/** How long to wait before asking again when the server would not say. */
export const KEY_GATE_RETRY_MS = 2000;

/**
 * Sends the page where the database key needs it to be: the port of
 * `PepperVaultGate` (`components/startup/pepper-vault-gate.tsx`).
 *
 * Asked once per page load, unless the page is already a set-up page or the
 * unlock page:
 *
 * - no key yet: to `/setup`;
 * - a key waiting for its passphrase: to `/unlock`;
 * - the key in hand but nobody to speak as (no character the user controls):
 *   to `/setup/profile`;
 * - the key held only in an environment variable: a banner offering to store
 *   it, which can be dismissed.
 *
 * A server that will not answer is asked again every two seconds.
 */
@Component({
  selector: 'qt-key-gate',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (showBanner()) {
      <div class="qt-alert qt-alert-info mx-4 mt-2 flex items-center justify-between text-sm">
        <span>
          Your encryption key is not yet stored in a .dbkey file.&ngsp;
          <a href="/setup" class="underline font-medium">Set it up now</a>&ngsp;
          for easier restarts.
        </span>
        <button
          type="button"
          (click)="showBanner.set(false)"
          class="qt-button qt-button-ghost text-xs px-2 py-1 ml-4"
          aria-label="Dismiss"
        >
          Dismiss
        </button>
      </div>
    }
  `,
})
export class KeyGate {
  private readonly navigator = inject(PageNavigator);
  private readonly readUnlockState = injectUnlockStateReader();
  private cancelled = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly showBanner = signal(false);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cancelled = true;
      if (this.retryTimer) clearTimeout(this.retryTimer);
    });

    // A set-up or unlock page reads the key's state itself.
    const path = this.navigator.path;
    if (path === '/setup' || path.startsWith('/setup/') || isUnlockPath(path)) return;
    void this.check();
  }

  private async check(): Promise<void> {
    let state;
    try {
      state = (await this.readUnlockState()).state;
    } catch {
      // The server is not ready, or not there: ask again.
      this.scheduleRetry();
      return;
    }
    if (this.cancelled) return;

    if (state === 'needs-setup') {
      this.navigator.go('/setup');
      return;
    }
    if (state === 'needs-passphrase') {
      // Always the unlock page for a passphrase, cold start or auto-lock.
      this.navigator.go('/unlock');
      return;
    }
    if (state === 'needs-vault-storage') this.showBanner.set(true);

    if (isInstanceReadyState(state)) {
      try {
        const data = await apiFetch<CharacterListResponse>('/api/v1/characters?controlledBy=user&limit=1');
        if (this.cancelled) return;
        if ((data.characters || []).length === 0) this.navigator.go('/setup/profile');
      } catch {
        // Not critical: the app is not blocked when this check fails.
      }
    }
  }

  private scheduleRetry(): void {
    if (this.cancelled) return;
    this.retryTimer = setTimeout(() => {
      if (!this.cancelled) void this.check();
    }, KEY_GATE_RETRY_MS);
  }
}

