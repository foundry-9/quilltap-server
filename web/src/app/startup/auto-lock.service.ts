import { DestroyRef, effect, inject, Injectable } from '@angular/core';

import {
  AUTOLOCK_ACTIVITY_CHANNEL,
  AUTOLOCK_WARNING,
  WARNING_TOAST_MS,
  readSharedActivity,
  saveAutoLockReturn,
  writeSharedActivity,
} from '@/lib/ui/startup/auto-lock';

import { injectUnlockState } from '../data/instance-ready';
import { ToastService } from '../ui/toast.service';
import { PageNavigator, isUnlockPath } from './page-navigator';

/** Activity is recorded at most this often. */
export const ACTIVITY_THROTTLE_MS = 30000;

/** How often the idle time is checked. */
export const IDLE_CHECK_MS = 60000;

const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'] as const;

interface LockConfig {
  hasUserPassphrase: boolean;
  autoLockMinutes: number | null;
}

/**
 * The auto-lock: the port of `AutoLockProvider`
 * (`components/providers/auto-lock-provider.tsx`). It watches for activity
 * and locks the instance after the idle time the user set. It does nothing
 * unless the user has a passphrase and has turned auto-lock on, and it is
 * inactive on the set-up and unlock pages.
 *
 * 1. Reads the lock settings from `GET /api/v1/system/unlock`
 *    (`queryKeys.system.unlock`, the entry the Auto-Lock settings card
 *    refreshes on save).
 * 2. Notes activity (at most once per 30 s) and shares it with the other open
 *    tabs (`localStorage` and a `BroadcastChannel`, through
 *    `lib/ui/startup/auto-lock.ts`), since the lock covers the whole instance.
 * 3. Checks the idle time every 60 s against the latest activity in any tab.
 * 4. Warns with a toast one minute before locking.
 * 5. Locks with `POST /api/v1/system/unlock?action=lock`, then loads
 *    `/unlock` as a new page, so nothing decrypted stays in memory or in the
 *    query cache.
 *
 * The start-up gate creates it; nothing else needs to.
 */
@Injectable({ providedIn: 'root' })
export class AutoLockService {
  private readonly navigator = inject(PageNavigator);
  private readonly toast = inject(ToastService);

  /** Inactive on the set-up and unlock pages, as decided when the page loads. */
  private readonly active = !(this.navigator.path.startsWith('/setup') || isUnlockPath(this.navigator.path));

  private readonly unlock = injectUnlockState({ enabled: this.active });

  private lastActivity = Date.now();
  private config: LockConfig | null = null;
  private warningShown = false;
  private locking = false;
  private throttleTimer: number | null = null;
  private channel: BroadcastChannel | null = null;

  constructor() {
    effect(() => {
      const data = this.unlock.data();
      if (!data) return;
      this.config = {
        hasUserPassphrase: data.hasUserPassphrase ?? false,
        autoLockMinutes: data.autoLockMinutes ?? null,
      };
      // A changed setting starts the warning afresh.
      this.warningShown = false;
    });

    if (!this.active) return;

    // Hear the other tabs' activity as it happens (storage is read again
    // before any lock as well, in case the channel is unavailable).
    try {
      this.channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(AUTOLOCK_ACTIVITY_CHANNEL);
    } catch {
      this.channel = null;
    }
    if (this.channel) {
      this.channel.onmessage = (event: MessageEvent) => {
        const at = (event.data as { type?: string; at?: unknown } | null)?.at;
        if (typeof at === 'number' && at > this.lastActivity) {
          this.lastActivity = at;
          this.warningShown = false;
        }
      };
    }
    // Opening a tab is activity.
    writeSharedActivity(this.lastActivity, this.channel);

    const onActivity = () => this.noteActivity();
    for (const event of ACTIVITY_EVENTS) {
      document.addEventListener(event, onActivity, { passive: true, capture: true });
    }

    const interval = window.setInterval(() => this.checkIdle(), IDLE_CHECK_MS);

    inject(DestroyRef).onDestroy(() => {
      for (const event of ACTIVITY_EVENTS) {
        document.removeEventListener(event, onActivity, { capture: true });
      }
      window.clearInterval(interval);
      try {
        this.channel?.close();
      } catch {
        // Already closed.
      }
      this.channel = null;
      if (this.throttleTimer !== null) window.clearTimeout(this.throttleTimer);
    });
  }

  private noteActivity(): void {
    if (this.throttleTimer !== null) return;
    this.lastActivity = Date.now();
    this.warningShown = false;
    writeSharedActivity(this.lastActivity, this.channel);
    this.throttleTimer = window.setTimeout(() => {
      this.throttleTimer = null;
    }, ACTIVITY_THROTTLE_MS);
  }

  /** The latest activity in this tab or any other. */
  private latestActivity(): number {
    const shared = readSharedActivity();
    if (shared > this.lastActivity) this.lastActivity = shared;
    return this.lastActivity;
  }

  private checkIdle(): void {
    const config = this.config;
    if (!config || !config.hasUserPassphrase || config.autoLockMinutes === null) return;

    // Read the shared clock at decision time: another tab may have recorded
    // activity this tab never saw.
    const idleMs = Date.now() - this.latestActivity();
    const lockThresholdMs = config.autoLockMinutes * 60000;
    const warningThresholdMs = Math.max(0, (config.autoLockMinutes - 1) * 60000);

    if (idleMs >= lockThresholdMs) {
      void this.lock();
    } else if (idleMs >= warningThresholdMs && !this.warningShown) {
      this.warningShown = true;
      this.toast.warning(AUTOLOCK_WARNING, WARNING_TOAST_MS);
    }
  }

  private async lock(): Promise<void> {
    if (this.locking) return;
    this.locking = true;

    // Where to come back to after the unlock.
    saveAutoLockReturn(location.pathname + location.search);

    try {
      await fetch('/api/v1/system/unlock?action=lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto: true }),
      });
    } catch {
      console.error('[AutoLock] Failed to call lock endpoint');
    }

    // A full page load, to discard decrypted data held in memory and caches.
    this.navigator.go('/unlock');
  }
}
