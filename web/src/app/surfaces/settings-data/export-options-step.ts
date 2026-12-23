import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { VaultPreview } from '@/lib/ui/import-export/types';
import { formatBytes } from '@/lib/utils/format-bytes';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Whether memories go too, and what the vaults weigh: the port of `ExportOptionsStep`. */
@Component({
  selector: 'qt-export-options-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      <p class="qt-text-small qt-text-secondary">Configure export options</p>
      <label class="flex items-start gap-3 border qt-border-default rounded-lg p-4 cursor-pointer hover:qt-bg-muted/50">
        <input
          #tick
          type="checkbox"
          class="w-4 h-4 mt-1"
          [checked]="includeMemories()"
          (change)="includeMemoriesChange.emit(tick.checked)"
        />
        <div class="flex-1">
          <p class="font-medium qt-text">Include associated memories</p>
          @if (memoryCount() > 0) {
            <p class="qt-text-small qt-text-secondary mt-1">{{ memoryCount() }} memories will be included</p>
          }
        </div>
      </label>

      @if (luggage(); as packed) {
        <div class="border qt-border-default rounded-lg p-4">
          <p class="font-medium qt-text">Every character travels with their vault</p>
          <p class="qt-text-small qt-text-secondary mt-1">
            {{ packed.vaults }} packed and labelled{{ packed.contents }} Expect a trunk of roughly {{ packed.weight }} — the photographs, as ever, are the heavy luggage.
          </p>
        </div>
      }
    </div>
  `,
})
export class ExportOptionsStep {
  readonly includeMemories = input.required<boolean>();
  readonly memoryCount = input.required<number>();
  /** What rides along with a characters export; null for every other kind. */
  readonly vaults = input.required<VaultPreview | null>();

  readonly includeMemoriesChange = output<boolean>();

  protected readonly luggage = computed(() => {
    const vaults = this.vaults();
    if (!vaults || vaults.stores <= 0) return null;
    const things = [
      vaults.documents > 0 ? count(vaults.documents, 'paper', 'papers') : '',
      vaults.blobs > 0 ? count(vaults.blobs, 'photograph', 'photographs') : '',
    ]
      .filter(Boolean)
      .join(' and ');
    return {
      vaults: count(vaults.stores, 'vault', 'vaults'),
      contents: things ? `: ${things}.` : '.',
      weight: formatBytes(vaults.estimatedBytes),
    };
  });
}
