import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { ImportKeyPreview } from '@/lib/ui/api-keys';

/**
 * The keys an export file holds, by label, provider and masked preview, before
 * they are imported: the port of `ImportKeysPreview`
 * (`components/settings/api-keys/ImportKeysPreview.tsx`).
 */
@Component({
  selector: 'qt-import-keys-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-4' },
  template: `
    @if (!signatureValid()) {
      <div class="p-3 rounded-lg qt-bg-warning/10 border qt-border-warning">
        <p class="qt-text-small qt-text-warning">
          <strong>Warning:</strong> The signature on this export file could not be verified. This may mean:
        </p>
        <ul class="list-disc list-inside qt-text-small qt-text-warning mt-2">
          <li>The file was exported by a different user</li>
          <li>The file was modified after export</li>
          <li>The file was exported from a different Quilltap instance</li>
        </ul>
        <p class="qt-text-small qt-text-warning mt-2">
          You can still import these keys, but verify they are correct before using them.
        </p>
      </div>
    }

    @if (duplicates() > 0) {
      <div class="p-3 rounded-lg qt-bg-info/10 border qt-border-info">
        <p class="qt-text-small qt-text-info">
          <strong>Note:</strong> {{ duplicates() }} key{{ duplicates() !== 1 ? 's' : '' }} already exist{{ duplicates() === 1 ? 's' : '' }} with the same provider and label. You can choose how to handle duplicates in the next step.
        </p>
      </div>
    }

    <div class="space-y-2">
      <p class="qt-text-label">Keys to import ({{ keys().length }}):</p>
      <div class="max-h-60 overflow-y-auto space-y-2">
        @for (key of keys(); track $index) {
          <div
            class="p-3 rounded-lg border"
            [class]="key.isDuplicate ? 'qt-bg-warning/5 qt-border-warning' : 'qt-bg-surface qt-border-default'"
          >
            <div class="flex items-center justify-between">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2">
                  <span class="font-medium qt-text-primary truncate">{{ key.label }}</span>
                  @if (key.isDuplicate) {
                    <span class="text-xs px-2 py-0.5 rounded qt-bg-warning/20 qt-text-warning">Duplicate</span>
                  }
                </div>
                <div class="flex items-center gap-2 mt-1">
                  <span class="text-xs px-2 py-0.5 rounded qt-bg-surface-alt qt-text-secondary">{{ key.provider }}</span>
                  <span class="qt-text-xs font-mono">{{ key.keyPreview }}</span>
                </div>
              </div>
            </div>
          </div>
        }
      </div>
    </div>
  `,
})
export class ImportKeysPreview {
  readonly keys = input.required<readonly ImportKeyPreview[]>();
  readonly signatureValid = input.required<boolean>();
  protected readonly duplicates = computed(() => this.keys().filter((key) => key.isDuplicate).length);
}
