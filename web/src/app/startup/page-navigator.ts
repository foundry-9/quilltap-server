import { Injectable } from '@angular/core';

/**
 * Where the page is and how it moves, for the start-up screens (5.0 port,
 * row A5): the gate, set-up, unlock and first run.
 *
 * Those screens are chosen by the address the page was loaded with, read once,
 * and every move between them is a full page load. React makes most of these
 * moves with a full load already (a just-unlocked database needs a fresh
 * session and empty caches; a lock must discard what is in memory); the few it
 * makes with the Next.js router land on a screen that starts from nothing, so
 * a full load shows the same thing. The workspace's router (row A6) is not
 * involved: none of these addresses is a workspace tab.
 *
 * A service so a spec can stand in for the window's `location`.
 */
@Injectable({ providedIn: 'root' })
export class PageNavigator {
  /** The path the page was loaded with. */
  readonly path: string = typeof location === 'undefined' ? '/' : location.pathname;

  /** The path and query the page was loaded with (what an auto-lock returns to). */
  readonly pathAndSearch: string =
    typeof location === 'undefined' ? '/' : location.pathname + location.search;

  /** Load `url` as a new page. */
  go(url: string): void {
    location.assign(url);
  }

  /** Load this page again. */
  reload(): void {
    location.reload();
  }
}

/** Whether `path` is one of first run's pages (`/setup` and below). React's layout tests `startsWith('/setup')`. */
export function isSetupPath(path: string): boolean {
  return path.startsWith('/setup');
}

/** Whether `path` is the unlock page. */
export function isUnlockPath(path: string): boolean {
  return path === '/unlock';
}
