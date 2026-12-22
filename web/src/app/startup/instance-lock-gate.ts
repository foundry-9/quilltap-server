import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { injectHealth } from './health';

/**
 * The full-screen notice shown when the instance lock stopped start-up: the
 * port of `InstanceLockGate` (`components/startup/instance-lock-gate.tsx`).
 *
 * Only a `held` conflict has a holder to describe. When the lock file could
 * not be read, or was caught half-written, the PID, host and time the server
 * reports are placeholders, so the screen shows the server's own account of
 * what went wrong instead.
 *
 * It is a blocked state of the whole window, not a dialog: there is nothing
 * to dismiss and nothing behind it to return to.
 */
@Component({
  selector: 'qt-instance-lock-gate',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (conflict(); as conflict) {
      <div class="fixed inset-0 z-[9999] flex items-center justify-center qt-pretheme-bg">
        <div class="qt-card mx-4 max-w-lg p-8 text-center">
          <div class="text-4xl mb-4" aria-hidden="true">&#x1F512;</div>
          @if (conflict.kind === 'held') {
            <h1 class="qt-heading-lg mb-2">Database In Use</h1>
            <p class="qt-text-secondary mb-6">
              Another Quilltap instance is already using this database.
              Running two instances against the same data can cause corruption.
            </p>

            <div class="qt-bg-surface-alt rounded-lg p-4 text-left text-sm mb-6 space-y-1">
              <div><span class="qt-text-secondary">Held by:</span> {{ environmentLabel() }}</div>
              <div><span class="qt-text-secondary">PID:</span> {{ conflict.pid }}</div>
              <div><span class="qt-text-secondary">Host:</span> {{ conflict.hostname }}</div>
              <div><span class="qt-text-secondary">Since:</span> {{ startedAt() }}</div>
            </div>

            <div class="text-left space-y-3">
              <p class="qt-label">To resolve this:</p>
              <ol class="list-decimal list-inside space-y-2 qt-text-small">
                <li>
                  Stop the other Quilltap instance, then restart this one.
                </li>
                <li>
                  If the other instance has already toddled off, simply restart Quilltap. A lock
                  left behind by a departed holder is claimed at start-up: at once when this
                  machine can see the holder is gone, otherwise once its heartbeat has been cold
                  for five minutes.
                </li>
                <li>
                  To see precisely who holds the lock, and how lately it stirred:<br />
                  <code class="qt-code-inline text-xs mt-1 inline-block">
                    npx quilltap lock status
                  </code>
                </li>
                <li>
                  If you need to force access (use with caution):<br />
                  <code class="qt-code-inline text-xs mt-1 inline-block">
                    npx quilltap lock override --write
                  </code>
                </li>
              </ol>
            </div>
          } @else {
            <h1 class="qt-heading-lg mb-2">
              {{ conflict.kind === 'unreadable' ? 'A Lock That Will Not Be Read' : 'A Lock Still Being Written' }}
            </h1>
            <p class="qt-text-secondary mb-6">
              {{
                conflict.kind === 'unreadable'
                  ? 'Quilltap found its lock file but could not read it, and so cannot tell whether another instance is using this database. Being a cautious sort, it declines to open the database on a guess.'
                  : 'Quilltap found a lock file that is only half written and was set down moments ago. Another Quilltap may be filling it in at this very instant, and barging in would be frightfully poor form.'
              }}
            </p>

            <div class="qt-bg-surface-alt rounded-lg p-4 text-left text-sm mb-6 space-y-1">
              <div><span class="qt-text-secondary">What the server found:</span></div>
              <div>{{ conflict.message }}</div>
            </div>

            <div class="text-left space-y-3">
              <p class="qt-label">To resolve this:</p>
              <ol class="list-decimal list-inside space-y-2 qt-text-small">
                @if (conflict.kind === 'unreadable') {
                  <li>
                    Make the lock file readable by the account Quilltap runs as (a permissions
                    muddle is the usual culprit), then restart Quilltap.
                  </li>
                  <li>
                    If you are quite certain no other Quilltap instance is running, you may delete
                    the lock file yourself and restart. The command-line clean-up will not remove a
                    file it cannot read.
                  </li>
                } @else {
                  <li>
                    Wait a few seconds and restart Quilltap. Should the file prove to be the leftover
                    of a crash rather than a work in progress, it is claimed on that next start.
                  </li>
                }
              </ol>
            </div>
          }

          <p class="qt-text-secondary text-xs mt-6">
            Once the way is clear, restart Quilltap; this page will bow out of its own accord
            the moment the server answers.
          </p>
        </div>
      </div>
    }
  `,
})
export class InstanceLockGate {
  private readonly health = injectHealth();

  protected readonly conflict = computed(() => this.health().lockConflict);

  /** Who holds the lock, in words. */
  protected readonly environmentLabel = computed(() => {
    const environment = this.conflict()?.environment;
    return environment === 'electron'
      ? 'the Electron app'
      : environment === 'docker'
        ? 'a Docker container'
        : 'a local server';
  });

  protected readonly startedAt = computed(() => {
    const conflict = this.conflict();
    return conflict ? new Date(conflict.startedAt).toLocaleString() : '';
  });
}
