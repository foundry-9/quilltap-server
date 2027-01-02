import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChild,
  effect,
  inject,
  signal,
  TemplateRef,
} from '@angular/core';

import { ThemeFallbackNotifier } from '../theme/theme-fallback-notifier';
import { ThemeService } from '../theme/theme.service';
import { AutoLockService } from './auto-lock.service';
import { FileProblemGate } from './file-problem-gate';
import { ProfileSetupPage } from './first-run/profile-setup-page';
import { ProviderSetupPage } from './first-run/provider-setup-page';
import { QuickSetupPage } from './first-run/quick-setup-page';
import { InstanceLockGate } from './instance-lock-gate';
import { KeyGate } from './key-gate';
import { PageNavigator, isSetupPath, isUnlockPath } from './page-navigator';
import { SessionService } from './session.service';
import { SetupPage } from './setup-page';
import { StartupNotices } from './startup-notices.service';
import { StartupProgress } from './startup-progress';
import { injectStartupPhase } from './startup-status';
import { UnlockPage } from './unlock-page';
import { VersionGuardGate } from './version-guard-gate';

/** The screens that stand in for the app while it is set up or locked. */
export type GatePage = 'setup' | 'profile' | 'quick' | 'providers' | 'unlock';

/** Which of the gate's own pages `path` asks for, or null for the app. */
export function gatePageFor(path: string): GatePage | null {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (isUnlockPath(trimmed)) return 'unlock';
  if (!isSetupPath(trimmed)) return null;
  switch (trimmed) {
    case '/setup/profile':
      return 'profile';
    case '/setup/quick':
      return 'quick';
    case '/setup/providers':
      return 'providers';
    default:
      // `/setup`, and any other address under it: the key page sends the
      // visitor on to whichever step is still owed.
      return 'setup';
  }
}

/**
 * The start-up gate: what stands between a loaded page and the app.
 *
 * The app is handed in as a template and is not created until the gate opens,
 * so nothing in it asks the server anything while the instance is being set
 * up, is locked or is still starting:
 *
 * ```html
 * <qt-startup-gate>
 *   <ng-template>…the app…</ng-template>
 * </qt-startup-gate>
 * ```
 *
 * In order:
 *
 * 1. **Stopped.** Another Quilltap holds the database (`qt-instance-lock-gate`),
 *    this one is older than the database (`qt-version-guard-gate`), or a file
 *    the instance needs is missing (`qt-file-problem-gate`): a full-screen
 *    notice over everything.
 * 2. **The key.** `qt-key-gate` sends the page to `/setup`, `/unlock` or
 *    `/setup/profile` when the key or the user's own character is missing.
 * 3. **Set-up and unlock pages** (`/setup`, `/setup/profile`, `/setup/quick`,
 *    `/setup/providers`, `/unlock`), chosen by the address the page was loaded
 *    with and drawn bare.
 * 4. **Starting.** `qt-startup-progress` while the session has not answered,
 *    while the server's start-up and the background work after it have not
 *    settled, and across the one reload that follows a held gate.
 * 5. **Open.** The app. Once it is drawn from a resolved start-up, a later
 *    unsettled answer (the server restarted, and the status was read again)
 *    neither takes it down nor reloads the page: what is typed in it stays.
 *
 * It also starts what the page runs headless from its first moment: the
 * session, the theme, the auto-lock and the start-up notices.
 */
@Component({
  selector: 'qt-startup-gate',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FileProblemGate,
    InstanceLockGate,
    KeyGate,
    NgTemplateOutlet,
    ProfileSetupPage,
    ProviderSetupPage,
    QuickSetupPage,
    SetupPage,
    StartupProgress,
    UnlockPage,
    VersionGuardGate,
  ],
  template: `
    <qt-key-gate />
    <qt-instance-lock-gate />
    <qt-version-guard-gate />
    <qt-file-problem-gate />
    @if (page) {
      <div class="flex flex-col h-screen qt-bg-default qt-text">
        <main class="qt-app-content flex-1 min-h-0 overflow-auto">
          @switch (page) {
            @case ('setup') {
              <qt-setup-page />
            }
            @case ('profile') {
              <qt-profile-setup-page />
            }
            @case ('quick') {
              <qt-quick-setup-page />
            }
            @case ('providers') {
              <qt-provider-setup-page />
            }
            @case ('unlock') {
              <qt-unlock-page />
            }
          }
        </main>
      </div>
    } @else if (holding()) {
      <qt-startup-progress />
    } @else {
      <ng-container [ngTemplateOutlet]="content()" />
    }
  `,
})
export class StartupGate {
  private readonly navigator = inject(PageNavigator);
  private readonly session = inject(SessionService);
  private readonly startup = injectStartupPhase();

  /** The app, created only once the gate opens. */
  protected readonly content = contentChild.required(TemplateRef);

  /** The gate's own page for this address, or null for the app. Decided once: every move is a page load. */
  protected readonly page = gatePageFor(this.navigator.path);

  // The app is displayable once a poll has answered and the background work
  // has settled, or start-up failed (the app itself then shows what failed).
  private readonly startupResolved = computed(
    () => this.startup.phase() != null && (this.startup.settled() || this.startup.phase() === 'failed'),
  );

  /**
   * The app has been drawn with start-up resolved. Sticky. An app drawn before
   * any status answered does not count: it may hold the settling window's empty
   * data, so the first unsettled answer still holds the gate and reloads.
   */
  private readonly opened = signal(false);

  /**
   * The gate had to hold, and has now settled: load the page once more, with
   * the start-up screen kept up across it. The page under the gate may have
   * been drawn with the empty data of the settling window. The reloaded page
   * finds the server settled, so it neither holds nor reloads.
   */
  private readonly reloadingAfterSettle = computed(
    () =>
      !this.opened() &&
      this.startup.everSettling() &&
      this.startupResolved() &&
      this.startup.phase() !== 'failed',
  );

  protected readonly holding = computed(() => {
    const startupNotResolved = !this.opened() && this.startup.phase() != null && !this.startupResolved();
    return this.session.status() === 'loading' || startupNotResolved || this.reloadingAfterSettle();
  });

  constructor() {
    // Headless from the first moment, on every page.
    inject(ThemeService);
    inject(ThemeFallbackNotifier);
    inject(AutoLockService);
    inject(StartupNotices).start();

    effect(() => {
      if (!this.page && this.startupResolved() && !this.holding()) this.opened.set(true);
    });

    let reloadStarted = false;
    effect(() => {
      // A set-up or unlock page is never held, so it never reloads.
      if (this.page || !this.reloadingAfterSettle() || reloadStarted) return;
      reloadStarted = true;
      this.navigator.reload();
    });
  }
}
