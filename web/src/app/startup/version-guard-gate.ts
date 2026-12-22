import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { injectHealth } from './health';

/**
 * The full-screen notice shown when the running Quilltap is older than the
 * one that last touched the database: the port of `VersionGuardGate`
 * (`components/startup/version-guard-gate.tsx`).
 *
 * It is a blocked state of the whole window, not a dialog: there is nothing
 * to dismiss and nothing behind it to return to.
 */
@Component({
  selector: 'qt-version-guard-gate',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (versionBlock(); as block) {
      <div class="fixed inset-0 z-[9999] flex items-center justify-center qt-pretheme-bg">
        <div class="qt-card mx-4 max-w-lg p-8 text-center">
          <div class="text-4xl mb-4" aria-hidden="true">&#x26A0;&#xFE0F;</div>
          <h1 class="qt-heading-lg mb-2">A Most Regrettable Anachronism</h1>
          <p class="qt-text-secondary mb-6">
            This edition of Quilltap (v{{ block.currentVersion }}) finds itself rather
            outpaced by progress. The database has already been attended to by a more
            advanced version (v{{ block.highestVersion }}), and permitting this older
            model to tinker with the works would be, to put it delicately, catastrophic.
          </p>

          <div class="qt-bg-surface-alt rounded-lg p-4 text-left text-sm mb-6 space-y-1">
            <div>
              <span class="qt-text-secondary">Running version:</span>&ngsp;
              <code class="qt-code-inline">{{ block.currentVersion }}</code>
            </div>
            <div>
              <span class="qt-text-secondary">Database version:</span>&ngsp;
              <code class="qt-code-inline">{{ block.highestVersion }}</code>
            </div>
          </div>

          <div class="text-left text-sm space-y-3">
            <p class="font-medium">To set things right:</p>
            <ol class="list-decimal list-inside space-y-2 qt-text-secondary">
              <li>
                Upgrade to Quilltap <strong>v{{ block.highestVersion }}</strong> or newer.
                This is by far the most civilised course of action.
              </li>
              <li>
                If the newer edition is the very thing that would not start (an upgrade
                that came to grief partway through its renovations), the way back is your
                most recent backup from before the upgrade: stop Quilltap and restore all
                three database files of the same vintage from&ngsp;
                <code class="qt-code-inline">data/backups/</code>, or restore a
                Backup &amp; Restore download taken beforehand. Mind that the House makes
                those copies but once a day, so the newest may be the better part of a day
                behind, and whatever was written after it will not come back. A database
                the newer edition has begun to alter is not one this edition can safely
                read.
              </li>
              <li>
                If you are quite certain you know what you are doing and have a backup,
                you may adjust the stored version via the CLI. First stop Quilltap entirely
                — the CLI will not write while a running server holds the instance lock —
                then run:<br />
                <code class="qt-code-inline text-xs mt-1 inline-block">
                  npx quilltap db sql "UPDATE instance_settings SET value = '{{ block.currentVersion }}' WHERE key = 'highest_app_version';" --write
                </code>
                <br />
                <span class="text-xs">
                  For an instance outside the usual place, add <code class="qt-code-inline">--instance &lt;name&gt;</code>&ngsp;
                  or <code class="qt-code-inline">--data-dir &lt;path&gt;</code>. Then start Quilltap again.
                </span>
              </li>
            </ol>
          </div>

          <p class="qt-text-secondary text-xs mt-6">
            This page will dismiss automatically should the situation resolve itself.
          </p>
        </div>
      </div>
    }
  `,
})
export class VersionGuardGate {
  private readonly health = injectHealth();

  protected readonly versionBlock = computed(() => this.health().versionBlock);
}
