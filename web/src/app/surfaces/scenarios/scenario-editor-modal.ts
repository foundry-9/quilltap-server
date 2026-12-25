import { ChangeDetectionStrategy, Component, OnInit, computed, input, output, signal } from '@angular/core';

import type { Scenario, ScenarioEditorInput, ScenarioWriteResult } from '@/lib/ui/scenario/scenario-file';

import { FormActions } from '../../ui/form-actions';
import { MarkdownField } from '../../ui/markdown-field';
import { Modal, ModalFooter } from '../../ui/modal';

/**
 * Writes or edits one scenario file. Mount it while it is wanted (`@if`), one
 * for each scenario: it reads `scenario` when it opens.
 *
 * `save` files what was written and answers with how that went; the dialog
 * shows a refusal and stays, and closes on success.
 */
@Component({
  selector: 'qt-scenario-editor-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormActions, MarkdownField, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="scenario() ? 'Edit scenario — ' + scenario()?.name : 'New scenario'"
      maxWidth="3xl"
      [showCloseButton]="true"
      [busy]="saving()"
      [dirty]="dirty()"
      (closed)="closed.emit()"
    >
      <div class="space-y-4">
        @if (!isEdit()) {
          <div>
            <label class="qt-text-label block mb-1" for="scenario-filename">Filename</label>
            <p class="qt-text-xs qt-text-secondary mb-1">
              Used as the file's name on disk (without \`.md\`). Allowed characters only; spaces are kept.
            </p>
            <input
              #filenameField
              id="scenario-filename"
              type="text"
              [value]="filename()"
              (input)="filename.set(filenameField.value)"
              class="qt-input w-full"
              placeholder="welcome-to-the-estate"
              maxlength="100"
            />
          </div>
        }

        <div>
          <label class="qt-text-label block mb-1" for="scenario-name">Name</label>
          <p class="qt-text-xs qt-text-secondary mb-1">
            Display title used in the new-chat dropdown.@if (isEdit()) {<ng-container> Stored in the file's frontmatter; if absent, the filename stands in.</ng-container>}
          </p>
          <input
            #nameField
            id="scenario-name"
            type="text"
            [value]="name()"
            (input)="name.set(nameField.value)"
            class="qt-input w-full"
            placeholder="Welcome to the Estate"
            maxlength="200"
          />
        </div>

        <div>
          <label class="qt-text-label block mb-1" for="scenario-description">Description (optional)</label>
          <p class="qt-text-xs qt-text-secondary mb-1">One-line subtitle shown beneath the name in the dropdown.</p>
          <input
            #descriptionField
            id="scenario-description"
            type="text"
            [value]="description()"
            (input)="description.set(descriptionField.value)"
            class="qt-input w-full"
            placeholder="A summer evening at the great estate."
            maxlength="500"
          />
        </div>

        <div class="flex items-center gap-2">
          <input
            #defaultField
            id="scenario-default"
            type="checkbox"
            [checked]="isDefault()"
            (change)="isDefault.set(defaultField.checked)"
            class="qt-checkbox"
          />
          <label for="scenario-default" class="qt-text-small">Use this scenario as the {{ defaultScopeLabel() }} default for new chats</label>
        </div>

        <div>
          <span class="qt-text-label block mb-1">Scenario body</span>
          <p class="qt-text-xs qt-text-secondary mb-2">
            The text that's woven into the system prompt. <code>{{ charToken }}</code> and <code>{{ userToken }}</code> are substituted at chat time.
          </p>
          <qt-markdown-field ariaLabel="Scenario body" minHeight="12rem" [value]="body()" (changed)="body.set($event)" />
        </div>

        @if (error(); as message) {
          <div class="qt-text-destructive text-sm" role="alert">{{ message }}</div>
        }
      </div>

      <ng-container qtModalFooter>
        <qt-form-actions
          [submitLabel]="isEdit() ? 'Save changes' : 'Create scenario'"
          [loading]="saving()"
          (cancelled)="closed.emit()"
          (submitted)="submit()"
        />
      </ng-container>
    </qt-modal>
  `,
})
export class ScenarioEditorModal implements OnInit {
  /** The scenario being edited; null writes a new one. */
  readonly scenario = input.required<Scenario | null>();
  /** Names the scope in "Use this scenario as the … default for new chats". */
  readonly defaultScopeLabel = input('default');
  readonly save = input.required<(input: ScenarioEditorInput) => Promise<ScenarioWriteResult>>();

  readonly closed = output<void>();

  protected readonly charToken = '{{char}}';
  protected readonly userToken = '{{user}}';
  protected readonly isEdit = computed(() => this.scenario() !== null);
  protected readonly filename = signal('');
  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly isDefault = signal(false);
  protected readonly body = signal('');
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly dirty = computed(() => {
    const opened = this.scenario();
    return (
      this.filename() !== (opened?.filename ?? '') ||
      this.name() !== (opened?.name ?? '') ||
      this.description() !== (opened?.description ?? '') ||
      this.isDefault() !== (opened?.isDefault ?? false) ||
      this.body() !== (opened?.body ?? '')
    );
  });

  ngOnInit(): void {
    const scenario = this.scenario();
    if (!scenario) return;
    this.filename.set(scenario.filename);
    this.name.set(scenario.name);
    this.description.set(scenario.description ?? '');
    this.isDefault.set(scenario.isDefault);
    this.body.set(scenario.body);
  }

  protected async submit(): Promise<void> {
    if (this.saving()) return;
    this.error.set(null);

    const body = this.body().trim();
    if (!body) return this.error.set('Scenario body cannot be empty.');
    const name = this.name().trim();
    if (!name) return this.error.set('Scenario must have a name.');
    const filename = this.filename().trim();
    if (!this.isEdit() && !filename) return this.error.set('Filename is required.');

    this.saving.set(true);
    try {
      const description = this.description().trim();
      const result = await this.save()({
        ...(this.isEdit() ? {} : { filename }),
        name,
        ...(description && { description }),
        isDefault: this.isDefault(),
        body,
      });
      if (result.ok) this.closed.emit();
      else this.error.set(result.error);
    } finally {
      this.saving.set(false);
    }
  }
}
