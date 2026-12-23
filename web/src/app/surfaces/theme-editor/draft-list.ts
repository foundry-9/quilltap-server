import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { idChangedNotice, importRefusal, type ImportRefusal } from '@/lib/ui/theme-editor/import-refusal';

import { Icon } from '../../ui/icon';
import { PageTitle } from '../../ui/page-title';
import { ToastService } from '../../ui/toast.service';
import { OpenGalleryButton } from '../theme-specimens/open-gallery-button';
import { DeleteDraftDialog, NewDraftDialog } from './draft-dialogs';
import { injectImportThemeDraft, injectThemeDraftList } from './drafts-data';
import { FileChooser } from './file-chooser';

function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** Calliope's Atelier: the list of theme drafts. The port of `components/theme-editor/DraftList.tsx`. */
@Component({
  selector: 'qt-draft-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteDraftDialog, FileChooser, Icon, NewDraftDialog, OpenGalleryButton, PageTitle],
  host: { class: 'block' },
  template: `
    <div class="max-w-4xl mx-auto p-4 space-y-4">
      <div class="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <qt-page-title kind="theme-editor" headingClass="qt-heading-2" />
          <p class="qt-text-small qt-text-secondary mt-1">Where themes are cut and fitted. Every change is worn by the whole of Quilltap at once while you work, and nothing is installed until you say so.</p>
        </div>
        <div class="flex gap-2 flex-wrap">
          <qt-open-gallery-button buttonClass="qt-button qt-button-secondary" />
          <qt-file-chooser
            [label]="importDraft.isPending() ? 'Opening the file…' : 'Open a theme file'"
            accept=".qtap-theme,application/zip"
            buttonClass="qt-button qt-button-secondary"
            [disabled]="importDraft.isPending()"
            (chosen)="openFile($event[0])"
          />
          <button type="button" class="qt-button qt-button-primary" (click)="creating.set(true)">
            <qt-icon name="plus" class="w-4 h-4" />
            <span class="ml-1">New theme</span>
          </button>
        </div>
      </div>

      @if (refusal(); as refused) {
        <div class="qt-alert-error flex items-start justify-between gap-3" role="alert">
          <div class="min-w-0">
            <p class="font-medium">“{{ refused.fileName }}” could not be opened. {{ refused.message }}</p>
            @if (refused.errors.length > 0) {
              <ul class="list-disc pl-5 mt-1 qt-text-small">
                @for (line of refused.errors; track $index) {
                  <li>{{ line }}</li>
                }
              </ul>
            }
          </div>
          <button type="button" class="qt-button qt-button-ghost qt-button-sm shrink-0" (click)="refusal.set(null)">Dismiss</button>
        </div>
      }

      @if (list.isLoading()) {
        <p class="qt-text-small qt-text-muted">Fetching the pattern books…</p>
      }
      @if (list.error(); as failure) {
        <p role="alert" class="qt-text-small qt-text-destructive">{{ worded(failure) }}</p>
      }
      @if (list.data(); as drafts) {
        @if (drafts.length === 0) {
          <div class="qt-card p-6 text-center">
            <p class="qt-text">The atelier stands empty.</p>
            <p class="qt-text-small qt-text-secondary mt-1">Commission a new theme to begin, from a blank canvas or a copy of one you admire.</p>
          </div>
        } @else {
          <ul class="space-y-2" aria-label="Theme drafts">
            @for (draft of drafts; track draft.id) {
              <li class="qt-card p-4 flex items-center justify-between gap-3 flex-wrap">
                <div class="min-w-0">
                  <p class="font-medium qt-text truncate">{{ draft.name }}</p>
                  <p class="qt-text-xs qt-text-secondary">Last changed {{ formatWhen(draft.updatedAt) }} · <span [class.qt-text-destructive]="draft.errorCount > 0">{{ draft.errorCount }} {{ draft.errorCount === 1 ? 'error' : 'errors' }}</span>, <span [class.qt-text-warning]="draft.warningCount > 0">{{ draft.warningCount }} {{ draft.warningCount === 1 ? 'warning' : 'warnings' }}</span></p>
                </div>
                <div class="flex gap-2">
                  <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="opened.emit(draft.id)">Open <span class="sr-only">{{ draft.name }}</span></button>
                  <button
                    type="button"
                    class="qt-button qt-button-ghost qt-button-sm"
                    [attr.aria-label]="'Delete ' + draft.name"
                    (click)="deleting.set({ id: draft.id, name: draft.name })"
                  >
                    <qt-icon name="trash" class="w-4 h-4" />
                  </button>
                </div>
              </li>
            }
          </ul>
        }
      }
    </div>

    @if (creating()) {
      <qt-new-draft-dialog (closed)="creating.set(false)" (created)="creating.set(false); opened.emit($event.id)" />
    }
    <qt-delete-draft-dialog [draft]="deleting()" (closed)="deleting.set(null)" (deleted)="deleting.set(null)" />
  `,
})
export class DraftList {
  /** A draft is to be opened: chosen, just begun, or just imported. */
  readonly opened = output<string>();

  private readonly toast = inject(ToastService);
  protected readonly list = injectThemeDraftList();
  protected readonly importDraft = injectImportThemeDraft();
  protected readonly creating = signal(false);
  protected readonly deleting = signal<{ id: string; name: string } | null>(null);
  protected readonly refusal = signal<ImportRefusal | null>(null);
  protected readonly formatWhen = formatWhen;

  protected worded(failure: Error): string {
    return apiErrorMessage(failure, 'The drafts could not be fetched.');
  }

  protected async openFile(file: File): Promise<void> {
    this.refusal.set(null);
    try {
      const result = await this.importDraft.mutateAsync(file);
      if (result.idChanged) this.toast.info(idChangedNotice(result), 12000);
      this.opened.emit(result.draft.id);
    } catch (error) {
      this.refusal.set(importRefusal(file.name, error));
    }
  }
}
