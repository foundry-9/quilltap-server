/**
 * What the auto-lock shares between the browser's tabs, and its timings.
 *
 * @module lib/ui/startup/auto-lock
 */

/** Where the address to return to after an auto-lock is kept (`sessionStorage`). */
export const AUTOLOCK_RETURN_KEY = 'quilltap-autolock-return'

/**
 * The address an auto-lock left to return to, or null when the page was not
 * locked by one. `sessionStorage`: it belongs to the tab that was locked.
 */
export function readAutoLockReturn(): string | null {
  return window.sessionStorage.getItem(AUTOLOCK_RETURN_KEY)
}

/** Leave the address to return to, just before the lock. */
export function saveAutoLockReturn(pathAndSearch: string): void {
  window.sessionStorage.setItem(AUTOLOCK_RETURN_KEY, pathAndSearch)
}

/**
 * Where a page found to be locked under it, by a restart or from another tab,
 * leaves its address: no idle time of its own locked it, so the unlock page
 * must not say so.
 */
export const LOCKED_RETURN_KEY = 'quilltap-locked-return'

/** Leave the address to return to, on finding the instance locked. */
export function saveLockedReturn(pathAndSearch: string): void {
  window.sessionStorage.setItem(LOCKED_RETURN_KEY, pathAndSearch)
}

/** The address to go back to after an unlock, however the page came to be locked. */
export function readUnlockReturn(): string | null {
  return readAutoLockReturn() || window.sessionStorage.getItem(LOCKED_RETURN_KEY)
}

/** Forget the address, once the page has gone back to it. */
export function clearUnlockReturn(): void {
  window.sessionStorage.removeItem(AUTOLOCK_RETURN_KEY)
  window.sessionStorage.removeItem(LOCKED_RETURN_KEY)
}

/** The idle warning, shown a minute before the lock. */
export const AUTOLOCK_WARNING =
  'Auto-Lock Warning: Quilltap will lock in approximately one minute due to inactivity. Move the mouse or press a key to remain.'

/** How long the idle warning stays up. */
export const WARNING_TOAST_MS = 30000;

/**
 * Where tabs share their latest activity. The lock is instance-wide, so the
 * idle clock must be too: a background tab left alone must not lock the
 * instance while the user works in another tab.
 */
export const AUTOLOCK_ACTIVITY_STORAGE_KEY = 'quilltap-autolock-last-activity';
export const AUTOLOCK_ACTIVITY_CHANNEL = 'quilltap-autolock';

/** The latest activity another tab recorded in storage, or 0. */
export function readSharedActivity(): number {
  try {
    const raw = window.localStorage.getItem(AUTOLOCK_ACTIVITY_STORAGE_KEY);
    const value = raw ? Number(raw) : 0;
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** Record this tab's activity where the other tabs read it. */
export function writeSharedActivity(at: number, channel: BroadcastChannel | null): void {
  try {
    if (readSharedActivity() < at) {
      window.localStorage.setItem(AUTOLOCK_ACTIVITY_STORAGE_KEY, String(at));
    }
  } catch {
    // Storage unavailable (private mode, quota); the channel still carries it.
  }
  try {
    channel?.postMessage({ type: 'activity', at });
  } catch {
    // A closed channel; storage still carries it.
  }
}
