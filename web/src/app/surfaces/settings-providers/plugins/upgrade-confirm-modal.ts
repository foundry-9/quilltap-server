import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { PluginUpgrade } from '@/lib/ui/plugins';

import { Icon } from '../../../ui/icon';
import { Modal, ModalFooter } from '../../../ui/modal';

/**
 * Confirms a breaking plugin upgrade, a major version, with links to the
 * changelog and repository to read first: the port of `UpgradeConfirmModal`
 * (`components/settings/plugins/UpgradeConfirmModal.tsx`).
 */
@Component({
  selector: 'qt-upgrade-confirm-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    @let offered = upgrade();
    <qt-modal title="Confirm Plugin Upgrade" maxWidth="md" (closed)="closed.emit()">
      <div class="space-y-4">
        <div class="qt-alert-warning flex items-start gap-3">
          <qt-icon name="alert-triangle" class="w-5 h-5 flex-shrink-0 mt-0.5 qt-text-warning" />
          <div>
            <h4 class="font-medium qt-text">Breaking Changes Detected</h4>
            <p class="qt-text-small mt-1 qt-text-secondary">
              This is a major version upgrade which may include breaking changes. We recommend reviewing the changelog before upgrading.
            </p>
          </div>
        </div>

        <div class="qt-card p-4">
          <h3 class="font-semibold qt-text">{{ offered.pluginTitle }}</h3>
          <p class="qt-text-small qt-text-secondary mt-1">{{ offered.packageName }}</p>
          @if (offered.pluginDescription) {
            <p class="qt-text-small mt-2">{{ offered.pluginDescription }}</p>
          }
          <div class="flex items-center gap-2 mt-4">
            <span class="qt-badge-secondary font-mono">v{{ offered.currentVersion }}</span>
            <qt-icon name="arrow-right" class="w-4 h-4 qt-text-secondary" />
            <span class="qt-badge-warning font-mono">v{{ offered.latestVersion }}</span>
          </div>
        </div>

        <div class="flex flex-wrap gap-3">
          @if (offered.changelogUrl) {
            <a
              [href]="offered.changelogUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="qt-button-secondary qt-button-sm inline-flex items-center gap-1.5"
            >
              View Changelog
              <qt-icon name="external-link" class="w-3.5 h-3.5" />
            </a>
          }
          @if (offered.repository) {
            <a
              [href]="offered.repository"
              target="_blank"
              rel="noopener noreferrer"
              class="qt-button-ghost qt-button-sm inline-flex items-center gap-1.5"
            >
              Repository
              <qt-icon name="external-link" class="w-3.5 h-3.5" />
            </a>
          }
          <a
            [href]="offered.npmUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="qt-button-ghost qt-button-sm inline-flex items-center gap-1.5"
          >
            npm
            <qt-icon name="external-link" class="w-3.5 h-3.5" />
          </a>
        </div>

        <p class="qt-text-small qt-text-secondary">
          After upgrading, the plugin will be reloaded. Some settings or behaviors may change. Make sure to test the plugin after the upgrade completes.
        </p>
      </div>

      <ng-container qtModalFooter>
        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button-secondary" [disabled]="upgrading()" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button-warning" [disabled]="upgrading()" (click)="confirmed.emit()">
            @if (upgrading()) {
              <span class="flex items-center gap-2"><span class="qt-spinner-sm"></span>Upgrading...</span>
            } @else {
              <ng-container>Upgrade Anyway</ng-container>
            }
          </button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class UpgradeConfirmModal {
  readonly upgrade = input.required<PluginUpgrade>();
  readonly upgrading = input.required<boolean>();
  readonly confirmed = output<void>();
  readonly closed = output<void>();
}
