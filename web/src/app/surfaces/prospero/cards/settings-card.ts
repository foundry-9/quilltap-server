import { ChangeDetectionStrategy, Component, computed, input, output, signal, untracked, viewChild } from '@angular/core';

import { RichEditor } from '../../../editor/rich-editor';
import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { StateEditor } from '../../salon-tools/state-editor';

/**
 * The project's standing instructions, saved with a button, and the way to
 * its state: the port of `SettingsCard`
 * (`app/prospero/[id]/components/SettingsCard.tsx`). It spans the grid, so the
 * editor has room.
 *
 * The editor's toolbar is lane L8's (`web/port/L17/divergences.md`).
 */
@Component({
  selector: 'qt-project-settings-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon, RichEditor, StateEditor],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      title="Project Settings"
      description="Instructions & project state"
      cardClass="col-span-full"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="settings" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <div class="space-y-4">
          <div>
            <div class="qt-text-label block mb-2">Project Instructions</div>
            <p class="qt-text-xs qt-text-secondary mb-2">
              These instructions are included in system prompts for all project chats.
            </p>
            <div
              class="rounded-lg border qt-border-default qt-bg-card qt-shadow-sm overflow-clip focus-within:outline-none focus-within:ring-2 focus-within:ring-ring"
              role="group"
              aria-label="Project instructions"
            >
              <div class="qt-doc-editor-with-gutter">
                <div class="flex-1">
                  <div class="relative">
                    <qt-rich-editor
                      ariaLabel="Project instructions"
                      minHeight="14rem"
                      lineHeight="1.6"
                      [value]="openingText()"
                      (changed)="report()"
                    />
                  </div>
                </div>
              </div>
            </div>
            <div class="mt-2 flex justify-end">
              <button type="button" class="qt-button qt-button-primary" [disabled]="!dirty()" (click)="saved.emit()">Save</button>
            </div>
          </div>

          <div class="flex items-center justify-between p-3 rounded-lg qt-border qt-bg-surface">
            <div>
              <h4 class="qt-label qt-text">Project State</h4>
              <p class="qt-text-xs qt-text-secondary">Persistent JSON data for games, inventory, and session tracking.</p>
            </div>
            <button
              type="button"
              class="qt-button qt-button-secondary qt-button-sm"
              (click)="editingState.set(true)"
            >
              View/Edit
            </button>
          </div>
        </div>
      </ng-template>
    </qt-collapsible-card>
    @if (editingState()) {
      <qt-state-editor entityType="project" [entityId]="projectId()" [entityName]="projectName()" (closed)="editingState.set(false)" />
    }
  `,
})
export class ProjectSettingsCard {
  readonly projectId = input.required<string>();
  readonly projectName = input.required<string>();
  /** The instructions' draft. */
  readonly instructions = input.required<string>();
  /** The draft differs from what is saved. */
  readonly dirty = input(false);
  readonly expanded = input(false);
  readonly toggled = output<void>();
  /** The instructions as they now read. */
  readonly edited = output<string>();
  /** Save the instructions, and nothing else. */
  readonly saved = output<void>();

  protected readonly editingState = signal(false);
  private readonly editor = viewChild(RichEditor);

  /**
   * What the editor starts from each time the card opens: the draft as it then
   * stands. The editor owns its text from there, as React's does, so the draft
   * coming back round does not reset it.
   */
  protected readonly openingText = computed(() => (this.expanded() ? untracked(this.instructions) : ''));

  protected report(): void {
    const editor = this.editor();
    if (editor) this.edited.emit(editor.getMarkdown());
  }
}
