import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { MarkdownField } from '../../../ui/markdown-field';
import { NotPortedNotice } from '../../../workspace/doors';

/**
 * The project's standing instructions, saved with a button, and the way to
 * its state: the port of `SettingsCard`
 * (`app/prospero/[id]/components/SettingsCard.tsx`). It spans the grid, so the
 * editor has room.
 *
 * The state editor is another lane's (L6; `web/port/L17/divergences.md`).
 */
@Component({
  selector: 'qt-project-settings-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon, MarkdownField],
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
            <qt-markdown-field ariaLabel="Project instructions" minHeight="14rem" [value]="instructions()" (changed)="edited.emit($event)" />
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
              (click)="notPorted.say('The state editor')"
            >
              View/Edit
            </button>
          </div>
        </div>
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectSettingsCard {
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

  protected readonly notPorted = inject(NotPortedNotice);
}
