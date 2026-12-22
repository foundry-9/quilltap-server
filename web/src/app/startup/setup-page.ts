import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import type { CharacterListResponse } from '@/lib/api/contract/responses/characters';
import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { passphraseError } from '@/lib/ui/first-run/passphrase';

import { injectUnlockStateReader } from '../data/instance-ready';
import { PageNavigator } from './page-navigator';
import { PassphraseFields } from './passphrase-fields';
import { RecoveryKeyScreen } from './recovery-key-screen';

type DbKeyState = UnlockStateResponse['state'] | 'loading';

let nextFieldId = 0;

/**
 * `/setup`: the database key. The port of `app/setup/page.tsx`.
 *
 * It asks what state the key is in and shows the form for it:
 *
 * - **no key yet**: generate one, optionally under a passphrase, then show it
 *   once on the recovery key screen (step 1 of first run);
 * - **the key held in an environment variable**: offer to store it in a
 *   `.dbkey` file, or skip;
 * - **a key waiting for its passphrase**: that is the unlock page's work;
 * - **the key in hand**: move on to whichever first-run step is still owed
 *   (the profile, then the provider), or to the app.
 *
 * When the server will not say, the page says so and offers **Retry** (#328).
 */
@Component({
  selector: 'qt-setup-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PassphraseFields, RecoveryKeyScreen],
  template: `
    @if (checkError()) {
      <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
        <div class="qt-card max-w-lg w-full p-6 space-y-4" role="alert">
          <h1 class="qt-heading-2">The Strongroom Will Not Answer</h1>
          <p class="qt-text-muted">
            Quilltap could not learn whether its encryption key is ready. The server may still be
            starting up, or may have stepped out for a moment.
          </p>
          <p class="qt-alert qt-alert-error text-sm">{{ checkError() }}</p>
          <button type="button" (click)="checkState()" class="qt-button qt-button-primary w-full py-2">
            Retry
          </button>
        </div>
      </div>
    } @else if (keyState() === 'loading') {
      <div class="qt-auth-page flex items-center justify-center min-h-screen">
        <div class="qt-spinner"></div>
      </div>
    } @else if (generatedKey()) {
      <qt-recovery-key-screen
        [recoveryKey]="generatedKey()"
        [requiresRestart]="requiresRestart()"
        (continued)="navigateAfterSetup()"
      />
    } @else {
      <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
        <div class="qt-card max-w-lg w-full p-6 space-y-4">
          @if (keyState() === 'needs-setup') {
            <h1 class="qt-heading-2">Welcome to Quilltap</h1>
            <p class="qt-text-muted">
              Quilltap needs an encryption key to protect your API keys and sensitive data.
              One will be generated automatically. You can optionally protect it with a passphrase.
            </p>
            <qt-passphrase-fields
              [fieldId]="fieldId"
              [(passphrase)]="passphrase"
              [(confirmPassphrase)]="confirmPassphrase"
              [disabled]="loading()"
              hint="If set, you will need to enter this passphrase each time Quilltap starts."
            />
            @if (error()) {
              <p role="alert" class="qt-alert qt-alert-error text-sm">{{ error() }}</p>
            }
            <button
              type="button"
              (click)="handleSetup()"
              [disabled]="loading()"
              class="qt-button qt-button-primary w-full py-2"
            >
              {{ loading() ? 'Setting up...' : passphrase() ? 'Set Up with Passphrase' : 'Set Up without Passphrase' }}
            </button>
          }

          @if (keyState() === 'needs-vault-storage') {
            <h1 class="qt-heading-2">Secure Your Encryption Key</h1>
            <p class="qt-text-muted">
              Your encryption key is set via environment variable. Store it in an encrypted .dbkey file
              so Quilltap can start without the environment variable in the future.
            </p>
            <qt-passphrase-fields
              [fieldId]="fieldId"
              [(passphrase)]="passphrase"
              [(confirmPassphrase)]="confirmPassphrase"
              [disabled]="loading()"
              hint="If set, you will need this passphrase when starting without the environment variable."
            />
            @if (error()) {
              <p role="alert" class="qt-alert qt-alert-error text-sm">{{ error() }}</p>
            }
            <div class="flex gap-2">
              <button
                type="button"
                (click)="handleStore()"
                [disabled]="loading()"
                class="qt-button qt-button-primary flex-1 py-2"
              >
                {{ loading() ? 'Storing...' : 'Store Key File' }}
              </button>
              <button
                type="button"
                (click)="navigateAfterSetup()"
                class="qt-button qt-button-secondary flex-1 py-2 opacity-60"
              >
                Skip for Now
              </button>
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class SetupPage {
  private readonly navigator = inject(PageNavigator);
  private readonly readUnlockState = injectUnlockStateReader();

  protected readonly fieldId = `qt-setup-${nextFieldId++}`;
  protected readonly keyState = signal<DbKeyState>('loading');
  protected readonly passphrase = signal('');
  protected readonly confirmPassphrase = signal('');
  protected readonly generatedKey = signal('');
  protected readonly requiresRestart = signal(false);
  protected readonly error = signal('');
  /** Set when the state check itself failed; the page then offers Retry instead of a spinner (#328). */
  protected readonly checkError = signal('');
  protected readonly loading = signal(false);

  constructor() {
    void this.checkState();
  }

  /** To `/setup/profile` if nobody speaks for the user, then `/setup/providers` if there is no profile, else the app. */
  protected async navigateAfterSetup(): Promise<void> {
    try {
      const data = await apiFetch<CharacterListResponse>('/api/v1/characters?controlledBy=user&limit=1');
      if ((data.characters || []).length === 0) {
        this.navigator.go('/setup/profile');
        return;
      }
    } catch {
      // Not critical: fall through to the profile check.
    }

    try {
      const data = await apiFetch<{ profiles?: unknown[] }>('/api/v1/connection-profiles');
      if ((data.profiles || []).length === 0) {
        this.navigator.go('/setup/providers');
        return;
      }
    } catch {
      // Not critical: fall through to the app.
    }

    this.navigator.go('/');
  }

  protected async checkState(): Promise<void> {
    this.checkError.set('');
    this.keyState.set('loading');
    let state: UnlockStateResponse['state'] | undefined;
    try {
      state = (await this.readUnlockState())?.state;
    } catch (err) {
      // A refusal, or an answer that was not JSON, is the server declining to
      // say; anything else is the request not arriving.
      this.checkError.set(
        err instanceof ApiFetchError || err instanceof SyntaxError
          ? apiErrorMessage(err, 'The strongroom would not say whether its encryption key is locked.')
          : 'Failed to check the encryption key status',
      );
      return;
    }
    if (!state) {
      this.checkError.set('The strongroom would not say whether its encryption key is locked.');
      return;
    }
    this.keyState.set(state);

    if (state === 'resolved') {
      void this.navigateAfterSetup();
    } else if (state === 'needs-passphrase') {
      // A passphrase is the unlock page's work, not this one's.
      this.navigator.go('/unlock');
    }
  }

  protected async handleSetup(): Promise<void> {
    this.error.set('');

    const invalid = passphraseError(this.passphrase(), this.confirmPassphrase());
    if (invalid) {
      this.error.set(invalid);
      return;
    }

    this.loading.set(true);
    try {
      const res = await fetch('/api/v1/system/unlock?action=setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: this.passphrase() }),
      });

      const data = (await res.json()) as { pepper: string; requiresRestart?: boolean };

      if (!res.ok) {
        this.error.set(errorSentence(data) ?? 'Setup failed');
        return;
      }

      this.generatedKey.set(data.pepper);
      this.requiresRestart.set(Boolean(data.requiresRestart));
      this.keyState.set('resolved');
    } catch {
      this.error.set('Failed to complete setup');
    } finally {
      this.loading.set(false);
    }
  }

  protected async handleStore(): Promise<void> {
    this.error.set('');

    const invalid = passphraseError(this.passphrase(), this.confirmPassphrase());
    if (invalid) {
      this.error.set(invalid);
      return;
    }

    this.loading.set(true);
    try {
      const res = await fetch('/api/v1/system/unlock?action=store', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: this.passphrase() }),
      });

      const data: unknown = await res.json();

      if (!res.ok) {
        this.error.set(errorSentence(data) ?? 'Failed to store the encryption key');
        return;
      }

      await this.navigateAfterSetup();
    } catch {
      this.error.set('Failed to store the encryption key');
    } finally {
      this.loading.set(false);
    }
  }
}
