import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';

import type { AvailableTool } from '@/lib/api/contract/responses/tools';
import { apiErrorMessage } from '@/lib/query/fetcher';

import { Modal } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { ToolSettingsContent } from './tool-settings-content';
import type { ToolSettingsDraft } from './tool-settings-draft';

/** The frame a chat's and a project's tool settings share: the switches, Cancel and Save. The caller holds the draft and does the saving. */
@Component({
  selector: 'qt-tool-settings-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ToolSettingsContent],
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    <qt-modal [title]="title()" [dirty]="draft().dirty()" (closed)="closed.emit()">
      <div class="qt-dialog-body qt-dialog-body-default">
        <ng-content />
        <qt-tool-settings-content
          [tools]="tools()"
          [draft]="draft()"
          [showAvailability]="showAvailability()"
          [loading]="loading()"
          [footerNote]="footerNote()"
        />
      </div>
      <div class="qt-dialog-footer qt-dialog-footer-default">
        <button type="button" class="qt-button-secondary" [disabled]="saving()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button-primary" [disabled]="saving() || !draft().dirty()" (click)="press()">{{ saving() ? 'Saving...' : 'Save' }}</button>
      </div>
    </qt-modal>
  `,
})
export class ToolSettingsDialog {
  readonly title = input.required<string>();
  readonly tools = input.required<readonly AvailableTool[]>();
  readonly draft = input.required<ToolSettingsDraft>();
  readonly footerNote = input.required<string>();
  readonly showAvailability = input(true);
  readonly loading = input(false);
  /** Saves the two lists; a refusal is thrown. */
  readonly save = input.required<(tools: string[], groups: string[]) => Promise<void>>();
  /** What a toast says when they are saved. */
  readonly savedWords = input.required<string>();
  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly saving = signal(false);

  protected async press(): Promise<void> {
    this.saving.set(true);
    try {
      await this.save()([...this.draft().disabledTools()], [...this.draft().disabledGroups()]);
      this.toasts.success(this.savedWords());
      this.closed.emit();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to save tool settings'));
    } finally {
      this.saving.set(false);
    }
  }
}
