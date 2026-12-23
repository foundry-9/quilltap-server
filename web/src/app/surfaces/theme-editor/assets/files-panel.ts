import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import type { DraftDetail } from '@/lib/themes/drafts/types';
import { themeDraftAction } from '@/lib/ui/theme-editor/drafts-client';
import { formatBytes } from '@/lib/utils/format-bytes';

import { Icon } from '../../../ui/icon';
import { DraftOperations } from '../draft-saver';
import { ConfirmRemoveDialog } from './shared';

const KIND_LABELS: Record<DraftDetail['files'][number]['kind'], string> = {
  manifest: 'Manifest',
  tokens: 'Tokens',
  styles: 'Stylesheet',
  font: 'Font',
  licence: 'Licence',
  image: 'Image',
  other: 'Other',
};

/** A share of a limit, as a whole percentage. */
const percent = (n: number, of: number): number => (of > 0 ? Math.min(100, Math.round((n / of) * 100)) : 0);

/**
 * The Files panel. The port of `components/theme-editor/assets/FilesPanel.tsx`.
 *
 * Every file in the draft with its size and what uses it, the totals against
 * the bundle's limits, "remove" for each unused one, and a link to the
 * draft's folder in the Scriptorium. What uses what is the server's file list
 * (the engine's `bundleFileUsage`); nothing here re-derives it.
 */
@Component({
  selector: 'qt-atelier-files',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmRemoveDialog, Icon],
  host: { class: 'block' },
  template: `
    @let totals = detail().totals;
    <div class="px-4 pb-4 space-y-3">
      <p class="qt-text-small">{{ totals.files }} of {{ totals.limits.files }} files ({{ percent(totals.files, totals.limits.files) }}%), {{ formatBytes(totals.bytes) }} of {{ formatBytes(totals.limits.bytes) }} ({{ percent(totals.bytes, totals.limits.bytes) }}%). No one file may pass {{ formatBytes(totals.limits.fileBytes) }}.</p>
      @if (tooLarge().length > 0) {
        <p class="qt-alert-warning qt-text-small" role="status">{{ tooLargePaths() }} {{ tooLarge().length === 1 ? 'is' : 'are' }} past the one-file limit, and the install will refuse {{ tooLarge().length === 1 ? 'it' : 'them' }}.</p>
      }
      @if (anyUnused()) {
        <p class="qt-text-xs qt-text-secondary">A file marked unused stays in the draft but is left out when the theme is installed.</p>
      }
      <div class="overflow-x-auto">
        <table class="w-full qt-text-small">
          <caption class="sr-only">Files in this draft</caption>
          <thead>
            <tr class="text-left qt-text-xs qt-text-secondary">
              <th scope="col" class="py-1 pr-3 font-medium">File</th>
              <th scope="col" class="py-1 pr-3 font-medium">Kind</th>
              <th scope="col" class="py-1 pr-3 font-medium text-right">Size</th>
              <th scope="col" class="py-1 pr-3 font-medium">Used by</th>
              <th scope="col" class="py-1 font-medium"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (file of detail().files; track file.path) {
              <tr class="border-t qt-border-default align-top">
                <td class="py-1.5 pr-3 font-mono break-all">{{ file.path }}</td>
                <td class="py-1.5 pr-3">{{ KIND_LABELS[file.kind] }}</td>
                <td class="py-1.5 pr-3 text-right whitespace-nowrap" [class.qt-text-destructive]="file.size > totals.limits.fileBytes">
                  @if (file.size > totals.limits.fileBytes) {
                    <qt-icon name="alert-triangle" class="qt-icon-inline-note" />
                  }
                  {{ formatBytes(file.size) }}
                  @if (file.size > totals.limits.fileBytes) {
                    <span class="sr-only"> (over the per-file limit)</span>
                  }
                </td>
                <td class="py-1.5 pr-3">
                  @if (file.unused) {
                    <span class="qt-badge-warning">Unused</span>
                  } @else if (file.usedBy.length > 0) {
                    {{ file.usedBy.join('; ') }}
                  } @else {
                    <span class="qt-text-muted">—</span>
                  }
                </td>
                <td class="py-1.5 text-right">
                  @if (file.unused) {
                    <button
                      type="button"
                      class="qt-button qt-button-ghost qt-button-sm"
                      [disabled]="operations.busy()"
                      [attr.aria-label]="'Remove ' + file.path"
                      (click)="removing.set(file.path)"
                    >
                      Remove
                    </button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <p class="qt-text-xs qt-text-secondary">The files live in the folder <span class="font-mono">Themes/{{ detail().id }}/</span> of Quilltap General. <a [href]="'/scriptorium/' + detail().mountPointId" class="qt-inline-link">Open Quilltap General in the Scriptorium</a></p>
    </div>
    <qt-confirm-remove-dialog [open]="removing() !== null" title="Remove this file?" confirmLabel="Remove file" [remove]="remove" (closed)="removing.set(null)">
      <p>{{ removing() }} leaves the draft for good. Nothing in the theme uses it.</p>
    </qt-confirm-remove-dialog>
  `,
})
export class FilesPanel {
  readonly detail = input.required<DraftDetail>();

  protected readonly operations = inject(DraftOperations);
  protected readonly removing = signal<string | null>(null);
  protected readonly KIND_LABELS = KIND_LABELS;
  protected readonly percent = percent;
  protected readonly formatBytes = formatBytes;

  protected readonly tooLarge = computed(() => this.detail().files.filter((file) => file.size > this.detail().totals.limits.fileBytes));
  protected readonly tooLargePaths = computed(() =>
    this.tooLarge()
      .map((file) => file.path)
      .join(', '),
  );
  protected readonly anyUnused = computed(() => this.detail().files.some((file) => file.unused));

  protected readonly remove = async (): Promise<boolean> => {
    const path = this.removing();
    if (!path) return false;
    const result = await this.operations.run((manifestRevision, id) => themeDraftAction(id, 'remove-file', { manifestRevision, path }));
    return result.ok;
  };
}
