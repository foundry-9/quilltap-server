import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, signal } from '@angular/core';

import { needsUserProfile } from '@/lib/ui/first-run/user-profile';
import { saveLockedReturn } from '@/lib/ui/startup/auto-lock';

import { injectUnlockStateReader, isInstanceReadyState } from '../data/instance-ready';
import { PageNavigator, isUnlockPath } from './page-navigator';
import { SessionService } from './session.service';

/** How long to wait before asking again when the server would not say. */
export const KEY_GATE_RETRY_MS = 2000;

/**
 * Sends the page where the database key needs it to be.
 *
 * Asked once per page load, unless the page is already a set-up page or the
 * unlock page:
 *
 * - no key yet: to `/setup`;
 * - a key waiting for its passphrase: to `/unlock`;
 * - the key in hand but nobody to speak as, and never has been
 *   (`needsUserProfile`): to `/setup/profile`;
 * - the key held only in an environment variable: a banner offering to store
 *   it, which can be dismissed.
 *
 * A server that will not answer is asked again every two seconds.
 *
 * After that it listens: an open page that finds the instance locked under it
 * (Quilltap restarted, or locked from another tab) goes to `/unlock`, where the
 * passphrase is typed, and comes back to its address after.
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

    const session = inject(SessionService);
    let left = false;
    effect(() => {
      if (!session.locked() || left) return;
      left = true;
      saveLockedReturn(location.pathname + location.search);
      this.navigator.go('/unlock');
    });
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
        const needed = await needsUserProfile();
        if (needed && !this.cancelled) this.navigator.go('/setup/profile');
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

