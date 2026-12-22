// `lib/download-utils.ts` reads the Electron shell's bridge (`window.quilltap`),
// declared in the file referenced here.
/// <reference path="../../../../types/quilltap-bridge.d.ts" />
import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { triggerDownload } from '@/lib/download-utils';
import { RECOVERY_KEY_FILE_NAME, recoveryKeyFileText } from '@/lib/ui/first-run/recovery-key-file';

import { copyToClipboard } from '../ui/copy-to-clipboard';
import { Icon } from '../ui/icon';
import { FirstRunStep } from './first-run-step';

/** The region the **Details** disclosure opens. Not a theme class: no `qt-` prefix. */
const DETAILS_REGION_ID = 'setup-recovery-key-details';

/**
 * Step 1 of first run, after the key is generated: **Save your recovery
 * key**. The port of `RecoveryKeyScreen`
 * (`components/setup-wizard/RecoveryKeyScreen.tsx`).
 *
 * The key is shown once, in a selectable block, with **Copy** and **Download
 * as file** (a text file built here, in the browser). Continue waits for
 * **I've saved it**: a speed bump, not a lock.
 *
 * The key is never logged, stored, put in an attribute or sent anywhere by
 * this screen; the log lines below name the action only.
 */
@Component({
  selector: 'qt-recovery-key-screen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FirstRunStep, Icon],
  template: `
    <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
      <div class="qt-card max-w-lg w-full p-6 space-y-4">
        <div>
          <qt-first-run-step [step]="1" />
          <h1 class="qt-heading-2">Save your recovery key</h1>
        </div>

        <div class="qt-alert qt-alert-warning">
          <p class="qt-text-small font-semibold">Save this recovery key now. It will not be shown again.</p>
          <p class="qt-text-xs qt-text-muted mt-1">It is the key you will need to recover your data.</p>
        </div>

        <pre class="qt-code-block p-3 text-sm break-all whitespace-pre-wrap select-all">{{ recoveryKey() }}</pre>

        <div class="flex flex-wrap gap-2">
          <button type="button" (click)="handleCopy()" class="qt-button qt-button-secondary flex-1 py-2">
            {{ clipboard.copied() ? 'Copied!' : 'Copy' }}
          </button>
          <button type="button" (click)="handleDownload()" class="qt-button qt-button-secondary flex-1 py-2">
            Download as file
          </button>
        </div>
        @if (copyFailed()) {
          <p role="status" class="qt-alert qt-alert-error text-sm">
            The clipboard declined the honor. Select the key above by hand, or download it as a file.
          </p>
        }
        @if (downloadFailed()) {
          <p role="status" class="qt-alert qt-alert-error text-sm">
            The file would not be written. Copy the key, or select it above by hand.
          </p>
        }

        <div>
          <button
            type="button"
            (click)="detailsOpen.set(!detailsOpen())"
            [attr.aria-expanded]="detailsOpen()"
            [attr.aria-controls]="detailsRegionId"
            class="qt-button qt-button-ghost qt-button-sm inline-flex items-center gap-1.5"
          >
            <qt-icon [name]="detailsOpen() ? 'chevron-down' : 'chevron-right'" class="w-4 h-4" />
            Details
          </button>
          <div [id]="detailsRegionId" [hidden]="!detailsOpen()">
            <p class="qt-text-xs qt-text-muted mt-1">
              If you ever need to recover your data without a passphrase, you will need this value
              set as the <code class="qt-code-inline">ENCRYPTION_MASTER_PEPPER</code> environment variable.
            </p>
          </div>
        </div>

        @if (requiresRestart()) {
          <div class="qt-alert qt-alert-warning">
            <p class="qt-text-small font-semibold">One last formality: please restart Quilltap.</p>
            <p class="qt-text-xs qt-text-muted mt-1">
              Your key is safely stored and your data is entirely intact — the strongroom door
              simply refused to swing back open on the first ask. Stop Quilltap and start it
              again, and the establishment will be in perfect working order.
            </p>
          </div>
        }

        <label class="flex items-center gap-2 qt-text-label qt-text">
          <input
            type="checkbox"
            [checked]="saved()"
            (change)="saved.set($any($event.target).checked)"
            class="qt-checkbox"
          />
          <span>I've saved it</span>
        </label>

        <button
          type="button"
          (click)="continued.emit()"
          [disabled]="!saved()"
          class="qt-button qt-button-primary w-full py-2"
        >
          {{ requiresRestart() ? 'Continue Anyway' : 'Continue to Quilltap' }}
        </button>
      </div>
    </div>
  `,
})
export class RecoveryKeyScreen {
  /** The key the set-up call returned. Held in the page's state only. */
  readonly recoveryKey = input.required<string>();
  /** The databases did not reopen after set-up: ask for a restart, offer Continue Anyway. */
  readonly requiresRestart = input(false);
  readonly continued = output<void>();

  protected readonly detailsRegionId = DETAILS_REGION_ID;
  protected readonly clipboard = copyToClipboard();
  protected readonly copyFailed = signal(false);
  protected readonly downloadFailed = signal(false);
  protected readonly detailsOpen = signal(false);
  protected readonly saved = signal(false);

  protected async handleCopy(): Promise<void> {
    console.debug('[Setup] Recovery key copy requested');
    const ok = await this.clipboard.copy(this.recoveryKey());
    this.copyFailed.set(!ok);
    if (!ok) console.debug('[Setup] Recovery key copy failed; the clipboard is unavailable');
  }

  protected async handleDownload(): Promise<void> {
    console.debug('[Setup] Recovery key download requested');
    this.downloadFailed.set(false);
    try {
      const blob = new Blob([recoveryKeyFileText(this.recoveryKey(), new Date())], {
        type: 'text/plain;charset=utf-8',
      });
      await triggerDownload(blob, RECOVERY_KEY_FILE_NAME);
    } catch (err) {
      this.downloadFailed.set(true);
      console.debug('[Setup] Recovery key download failed', {
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
