import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { pollUntilInstanceReady } from '@/lib/query/instance-ready';
import { clearUnlockReturn, readAutoLockReturn, readUnlockReturn } from '@/lib/ui/startup/auto-lock';

import { injectUnlockState, injectUnlockStateReader, isInstanceReadyState } from '../data/instance-ready';
import { PageNavigator } from './page-navigator';

type DbKeyState = UnlockStateResponse['state'] | 'loading';

/** How long to wait before asking the key's state again when the server would not say. */
export const UNLOCK_RETRY_MS = 2000;

/** How many wrong passphrases the page takes before it stops asking. */
export const MAX_UNLOCK_ATTEMPTS = 3;

let nextFieldId = 0;

/**
 * `/unlock`: the passphrase.
 *
 * It asks the key's state until it gets a usable answer (a cold server can
 * refuse, or answer something that is not JSON, while it starts). A key
 * already in hand returns to the app; no key at all goes to `/setup`; a key
 * waiting for its passphrase shows the form.
 *
 * After an auto-lock the page says so and returns to the address the lock
 * left for it (`lib/ui/startup/auto-lock.ts`). Three wrong passphrases stop the form.
 * Any other refusal is not a wrong passphrase: the page asks the key's state
 * again, and returns to the app if another tab has unlocked it meanwhile.
 *
 * While the form shows, stopped or not, the page also watches the key's state,
 * so an unlock in another tab brings this one back without a submit (#1069).
 */
@Component({
  selector: 'qt-unlock-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (state() !== 'needs-passphrase') {
      <div class="qt-auth-page flex flex-col items-center justify-center gap-3 min-h-screen">
        <div class="qt-spinner"></div>
        @if (retrying()) {
          <p class="qt-text-small qt-text-muted" role="status">
            The front desk is not answering just yet. Ringing again presently&hellip;
          </p>
        }
      </div>
    } @else {
      <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
        <div class="qt-card max-w-lg w-full p-6 space-y-4">
          <h1 class="qt-heading-2">
            {{ isAutoLockReturn ? 'The Establishment Has Been Secured' : 'Quilltap Awaits Your Credentials' }}
          </h1>
          <p class="qt-text-muted">
            {{
              isAutoLockReturn
                ? 'Quilltap has locked itself after a period of inactivity, much as a conscientious butler secures the silver when the household retires for the evening. Kindly supply your passphrase to resume where you left off.'
                : 'Your encryption key is protected by a passphrase, rather like a safe-deposit box that requires both key and signature. Kindly supply it so the establishment may open for the day.'
            }}
          </p>
          <div>
            <label [attr.for]="fieldId + '-f0'" class="qt-text-label block mb-1">Passphrase</label>
            <input
              #passphraseField
              [id]="fieldId + '-f0'"
              type="password"
              [value]="passphrase()"
              (input)="passphrase.set($any($event.target).value)"
              placeholder="Enter your passphrase"
              class="qt-input w-full p-2"
              [disabled]="loading() || attempts() >= maxAttempts"
              (keydown.enter)="handleUnlock()"
              [attr.aria-invalid]="error() ? true : null"
              [attr.aria-describedby]="error() ? fieldId + '-error' : null"
            />
          </div>
          @if (error()) {
            <p [id]="fieldId + '-error'" role="alert" class="qt-alert qt-alert-error text-sm">{{ error() }}</p>
          }
          <button
            type="button"
            (click)="handleUnlock()"
            [disabled]="loading() || attempts() >= maxAttempts"
            class="qt-button qt-button-primary w-full py-2"
          >
            {{ loading() ? 'Unlocking...' : 'Unlock' }}
          </button>
          @if (isAutoLockReturn) {
            <p class="qt-text-xs qt-text-muted text-center">
              This lock was triggered by the auto-lock idle timer. Your work remains exactly as you left it.
            </p>
          }
        </div>
      </div>
    }
  `,
})
export class UnlockPage {
  private readonly navigator = inject(PageNavigator);
  private readonly readUnlockState = injectUnlockStateReader();
  private readonly passphraseField = viewChild<ElementRef<HTMLInputElement>>('passphraseField');
  private cancelled = false;
  /** The page has already asked to go: the first way out is the only one. */
  private leaving = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  protected readonly maxAttempts = MAX_UNLOCK_ATTEMPTS;
  protected readonly fieldId = `qt-unlock-${nextFieldId++}`;
  protected readonly state = signal<DbKeyState>('loading');
  protected readonly passphrase = signal('');
  protected readonly error = signal('');
  protected readonly loading = signal(false);
  protected readonly attempts = signal(0);
  /** The state check failed and is being tried again. */
  protected readonly retrying = signal(false);
  /** Whether an auto-lock brought the page here: it left an address to return to. */
  protected readonly isAutoLockReturn = !!readAutoLockReturn();

  /** The key's state, asked for while the form shows (before that, `checkState` asks). */
  private readonly watched = injectUnlockState(() => ({
    enabled: this.state() === 'needs-passphrase',
    refetchInterval: pollUntilInstanceReady,
  }));

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cancelled = true;
      if (this.timer) clearTimeout(this.timer);
    });

    // The field takes the focus when the form appears.
    let focused = false;
    effect(() => {
      const field = this.passphraseField();
      if (field && !focused) {
        focused = true;
        field.nativeElement.focus();
      }
    });

    // Another tab unlocked the instance while the form was showing.
    effect(() => {
      if (this.state() === 'needs-passphrase' && isInstanceReadyState(this.watched.data()?.state)) {
        this.returnToApp();
      }
    });

    void this.checkState();
  }

  /**
   * Go back to the app, once. The watch can hear of this page's own unlock
   * before its answer arrives, and the return address is read only once.
   */
  private returnToApp(): void {
    if (this.leaving || this.cancelled) return;
    this.leaving = true;
    const returnUrl = readUnlockReturn() || '/';
    clearUnlockReturn();
    // A full page load, so every piece of client state starts again.
    this.navigator.go(returnUrl);
  }

  private async checkState(): Promise<void> {
    try {
      const data = await this.readUnlockState();
      if (this.cancelled) return;
      if (typeof data?.state !== 'string') throw new Error('no state in response');

      this.retrying.set(false);
      this.state.set(data.state);

      if (isInstanceReadyState(data.state)) {
        // The key is in hand.
        this.returnToApp();
      } else if (data.state === 'needs-setup') {
        // A cold start, not an auto-lock.
        this.navigator.go('/setup');
      }
    } catch {
      if (this.cancelled) return;
      this.retrying.set(true);
      this.timer = setTimeout(() => void this.checkState(), UNLOCK_RETRY_MS);
    }
  }

  /** Whether the key is in hand after all. A state that cannot be read is a no. */
  private async unlockedElsewhere(): Promise<boolean> {
    try {
      return isInstanceReadyState((await this.readUnlockState())?.state);
    } catch {
      return false;
    }
  }

  protected async handleUnlock(): Promise<void> {
    this.error.set('');

    if (!this.passphrase()) {
      this.error.set('A passphrase is required to unlock.');
      return;
    }

    this.loading.set(true);
    try {
      const res = await fetch('/api/v1/system/unlock?action=unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: this.passphrase() }),
      });

      const data: unknown = await res.json();

      if (!res.ok && res.status !== 401) {
        if (await this.unlockedElsewhere()) {
          this.returnToApp();
          return;
        }
        this.error.set(errorSentence(data) ?? 'Failed to unlock. The server may have gone on holiday.');
        return;
      }

      if (!res.ok) {
        const attempts = this.attempts() + 1;
        this.attempts.set(attempts);
        if (attempts >= MAX_UNLOCK_ATTEMPTS) {
          this.error.set(
            'Three attempts exhausted. You may set ENCRYPTION_MASTER_PEPPER as an environment variable and restart.',
          );
        } else {
          this.error.set(errorSentence(data) ?? 'That passphrase did not work. Do try again.');
        }
        return;
      }

      this.returnToApp();
    } catch {
      this.error.set('Failed to unlock. The server may have gone on holiday.');
    } finally {
      this.loading.set(false);
    }
  }
}
