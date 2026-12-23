import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { injectCreateProject } from '../../data/projects';
import { Modal, ModalFooter } from '../../ui/modal';
import { injectItemDialog } from '../item-browser/item-dialog';

/**
 * Names a new project and makes it: the port of `CreateProjectDialog`
 * (`components/projects/CreateProjectDialog.tsx`) and of what its callers do
 * with the answer. Opened through `NewProjectDialog`.
 *
 * The fields are the form's own, as React's are, so the dialog only notes that
 * something was typed: a stray click must not throw it away (#516). Each
 * opening draws new ones, and starts clean.
 */
@Component({
  selector: 'qt-create-project-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    @if (dialog.isOpen()) {
      <qt-modal title="Create Project" maxWidth="md" [dirty]="typed()" (closed)="close()">
        <form id="create-project-form" (submit)="create($event)" (input)="typed.set(true)">
          <div class="mb-4">
            <label for="create-project-name" class="qt-label mb-2 block">Name</label>
            <input
              id="create-project-name"
              type="text"
              name="name"
              required
              maxlength="100"
              placeholder="My Project"
              class="qt-input"
            />
          </div>
          <div>
            <label for="create-project-description" class="qt-label mb-2 block">Description (optional)</label>
            <textarea
              id="create-project-description"
              name="description"
              maxlength="2000"
              rows="3"
              placeholder="What is this project about?"
              class="qt-textarea"
            ></textarea>
          </div>
        </form>
        <ng-container qtModalFooter>
          <button type="button" class="qt-button-secondary" (click)="close()">Cancel</button>
          <button type="submit" form="create-project-form" class="qt-button-primary">Create</button>
        </ng-container>
      </qt-modal>
    }
  `,
})
export class CreateProjectDialog {
  protected readonly dialog = injectItemDialog<never>();
  protected readonly typed = signal(false);
  private readonly createProject = injectCreateProject();

  protected close(): void {
    this.dialog.close();
    this.typed.set(false);
  }

  /** A refusal leaves the dialog open with what was typed. */
  protected async create(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const fields = new FormData(event.currentTarget as HTMLFormElement);
    const name = fields.get('name') as string;
    const description = fields.get('description') as string;
    if (await this.createProject(name, description || null)) this.close();
  }
}
