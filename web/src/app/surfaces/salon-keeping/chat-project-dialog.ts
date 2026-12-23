import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';

import { injectPatchChat } from '../../data/patch-chat';
import { injectProjects } from '../../data/projects';
import { Modal, ModalFooter } from '../../ui/modal';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';

/**
 * Puts the chat in a project, or takes it out of one: the port of
 * `ChatProjectModal` (`components/chat/ChatProjectModal.tsx`).
 */
@Component({
  selector: 'qt-chat-project-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <!-- A picker: there is nothing typed to guard. -->
    <qt-modal
      title="Assign to Project"
      [dirty]="false"
      [closeOnClickOutside]="!saving()"
      [closeOnEscape]="!saving()"
      (closed)="dialog.close()"
    >
      <div class="space-y-4">
        @if (session.chat()?.projectName; as name) {
          <p class="qt-text-small">Currently in: <span class="font-medium">{{ name }}</span></p>
        }
        <div>
          <label for="chat-project" class="qt-label mb-2">Select Project</label>
          <select
            #choice
            id="chat-project"
            class="qt-select w-full"
            [disabled]="saving() || projects.isLoading()"
            (change)="selected.set(choice.value || null)"
          >
            <option value="" [selected]="!selected()">No project</option>
            @for (project of projects.data() ?? []; track project.id) {
              <option [value]="project.id" [selected]="project.id === selected()">{{ project.name }}</option>
            }
          </select>
          @if (projects.isLoading()) {
            <p class="qt-text-xs mt-2">Loading projects...</p>
          }
        </div>
        <p class="qt-text-xs qt-text-secondary">
          Organize this chat by assigning it to a project, or remove it from its current project.
        </p>
      </div>
      <ng-container qtModalFooter>
        <div class="flex justify-end gap-2">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="saving()" (click)="dialog.close()">Cancel</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="saving() || projects.isLoading()" (click)="save()">
            {{ saving() ? 'Saving...' : 'Save' }}
          </button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class ChatProjectDialog {
  protected readonly dialog = inject(SalonDialogRef);
  protected readonly session = inject(SalonSession);
  protected readonly projects = injectProjects<{ id: string; name: string }>();
  private readonly writer = injectPatchChat(this.session.chatId, { through: (write) => this.session.data.changing(write) });

  private readonly current = computed(() => this.session.chat()?.projectId ?? null);
  /** The project chosen; the chat's own until one is, and again when that changes. */
  protected readonly selected = linkedSignal(() => this.current());
  protected readonly saving = computed(() => this.writer.isSaving('projectId'));

  protected async save(): Promise<void> {
    const projectId = this.selected();
    if (projectId === this.current()) {
      this.dialog.close();
      return;
    }
    const name = this.projects.data()?.find((project) => project.id === projectId)?.name;
    const saved = await this.writer.patch(
      { projectId },
      {
        success: projectId ? `Chat moved to "${name}"` : 'Chat removed from project',
        failure: 'Failed to update project',
      },
    );
    if (!saved) return;
    void this.session.data.fetchChat();
    this.dialog.close();
  }
}
