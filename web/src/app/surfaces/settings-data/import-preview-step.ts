import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { formatDateTime } from '@/lib/format-time';
import { toExportEntityType } from '@/lib/ui/import-export/preview';
import { ENTITY_TYPE_LABELS, type ImportPreviewUI } from '@/lib/ui/import-export/types';

import { Spinner } from '../../ui/spinner';
import { ErrorBox } from './error-box';

/** One thing an import file holds, as the server lists it. */
interface PreviewEntity {
  id: string;
  name?: string;
  title?: string;
  exists: boolean;
  /** Short note from the server, e.g. which plugin secrets were withheld. */
  detail?: string;
  /** A document store that reads a folder on this machine: the folder it names. */
  basePath?: string;
}

/** What an import file holds, each with its box. */
@Component({
  selector: 'qt-import-preview-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorBox, Spinner],
  host: { class: 'contents' },
  template: `
    @if (loading()) {
      <div class="flex justify-center py-8"><qt-spinner svgClass="w-6 h-6" /></div>
    } @else if (error(); as message) {
      <qt-data-error-box [message]="message" />
    } @else if (preview(); as shown) {
      <div class="space-y-4">
        <div class="p-4 qt-bg-muted/50 rounded-lg space-y-2">
          <div>
            <p class="qt-text-small qt-text-secondary">Export Type</p>
            <p class="font-medium qt-text">{{ shown.manifest.exportType }}</p>
          </div>
          <div>
            <p class="qt-text-small qt-text-secondary">Created</p>
            <p class="font-medium qt-text">{{ when(shown.manifest.createdAt) }}</p>
          </div>
          <div>
            <p class="qt-text-small qt-text-secondary">App Version</p>
            <p class="font-medium qt-text">{{ shown.manifest.appVersion }}</p>
          </div>
        </div>

        <div class="space-y-3 max-h-96 overflow-y-auto">
          @for (group of groups(); track group.kind) {
            <div class="border qt-border-default rounded-lg p-4 space-y-2">
              <div class="flex items-center justify-between">
                <h4 class="font-medium qt-text">{{ group.label }}</h4>
                <span class="qt-text-small qt-text-secondary">{{ group.chosen.length }} of {{ group.entities.length }}</span>
              </div>
              <div class="space-y-1 max-h-32 overflow-y-auto">
                @for (entity of group.entities; track entity.id) {
                  <label class="flex items-center gap-2 p-2 hover:qt-bg-muted/50 rounded cursor-pointer">
                    <input
                      type="checkbox"
                      class="w-4 h-4"
                      [checked]="group.chosen.includes(entity.id)"
                      (change)="toggled.emit({ kind: group.kind, id: entity.id })"
                    />
                    <span class="qt-text flex-1">
                      {{ entity.name || entity.title }}
                      @if (entity.detail) {
                        <span class="block qt-text-small qt-text-secondary">{{ entity.detail }}</span>
                      }
                      @if (entity.basePath !== undefined) {
                        <span class="block qt-text-small qt-text-warning">
                          Points at a folder on this machine:
                          <code class="break-all">{{ entity.basePath || '(no path given)' }}</code>. Kindly inspect it in the Scriptorium before lighting the lamps.
                        </span>
                      }
                    </span>
                    @if (entity.exists) {
                      <span class="text-xs qt-bg-warning/10 qt-text-warning px-2 py-1 rounded">Exists</span>
                    }
                  </label>
                }
              </div>
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class ImportPreviewStep {
  readonly loading = input.required<boolean>();
  readonly preview = input.required<ImportPreviewUI | null>();
  /** Why the file's contents could not be shown. */
  readonly error = input.required<string | null>();
  readonly selectedIds = input.required<Record<string, string[]>>();
  readonly toggled = output<{ kind: string; id: string }>();

  protected readonly when = formatDateTime;

  /** The lists that hold something, in the server's order; memories are the options step's. */
  protected readonly groups = computed(() =>
    Object.entries(this.preview()?.entities ?? {})
      .filter(([kind, entities]) => kind !== 'memories' && entities?.length > 0)
      .map(([kind, entities]) => ({
        kind,
        label: ENTITY_TYPE_LABELS[toExportEntityType(kind)],
        entities: entities as PreviewEntity[],
        chosen: this.selectedIds()[kind] ?? [],
      })),
  );
}
