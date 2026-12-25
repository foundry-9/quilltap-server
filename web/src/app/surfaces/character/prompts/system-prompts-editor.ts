import { ChangeDetectionStrategy, Component, computed, input, output, signal, viewChild } from '@angular/core';

import { INITIAL_FORM_DATA, type CharacterSystemPrompt, type PromptFormData, type PromptTemplate } from '@/lib/ui/character/system-prompts';

import { injectPromptTemplates } from '../../../data/profiles';
import { ImportModal } from './import-modal';
import { PreviewModal } from './preview-modal';
import { PromptList } from './prompt-list';
import { PromptModal } from './prompt-modal';
import { injectSystemPrompts } from './system-prompts-data';

const NO_TEMPLATES: PromptTemplate[] = [];

/** The open prompt form: what it began with, and the prompt it edits. */
interface OpenForm {
  opening: PromptFormData;
  editing: CharacterSystemPrompt | null;
}

/**
 * The character's named system prompts: list, create, import, edit, preview,
 * delete, and the star that sets the default.
 */
@Component({
  selector: 'qt-system-prompts-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImportModal, PreviewModal, PromptList, PromptModal],
  host: { class: 'block' },
  template: `
    @if (data.loading()) {
      <div class="text-center py-8 qt-text-secondary">Loading prompts...</div>
    } @else {
      <div class="space-y-4">
        <div class="flex justify-between items-center">
          <div>
            <h3 class="qt-heading-4 qt-text">System Prompts</h3>
            <p class="qt-text-small">Manage multiple system prompts for {{ characterName() }}. Select which one to use when creating or configuring a chat.</p>
          </div>
          <div class="flex gap-2">
            <button type="button" class="qt-button-secondary" (click)="openImport()">Import Template</button>
            <button type="button" class="qt-button-primary" (click)="openCreate()">+ Add Prompt</button>
          </div>
        </div>

        <!-- The form's own failure is told in its dialog, which covers this (#878). -->
        @if (pageError(); as message) {
          <div class="qt-alert-error">{{ message }}</div>
        }
        @if (data.success(); as message) {
          <div class="qt-alert-success">{{ message }}</div>
        }

        <qt-system-prompt-list
          [prompts]="data.prompts()"
          [saving]="data.saving()"
          (previewAsked)="previewing.set($event)"
          (editAsked)="openEdit($event)"
          (defaultAsked)="data.setDefault($event)"
          (deleteAsked)="remove($event)"
          (createAsked)="openCreate()"
          (importAsked)="openImport()"
        />

        @if (form(); as open) {
          <qt-system-prompt-modal
            [opening]="open.opening"
            [editing]="!!open.editing"
            [saving]="data.saving()"
            [error]="formError()"
            (closed)="closeForm()"
            (submitted)="save($event)"
          />
        }
        @if (importing()) {
          <qt-prompt-import-modal
            [loading]="templatesQuery.isLoading()"
            [templates]="templates()"
            (closed)="importing.set(false)"
            (picked)="startFrom($event)"
          />
        }
        @if (previewing(); as prompt) {
          <qt-prompt-preview-modal [prompt]="prompt" (closed)="previewing.set(null)" (editAsked)="editPreviewed($event)" />
        }
      </div>
    }
  `,
})
export class SystemPromptsEditor {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();
  /** A prompt was written: the character's row has changed. */
  readonly updated = output<void>();

  protected readonly data = injectSystemPrompts(this.characterId, () => this.updated.emit());
  private readonly list = viewChild(PromptList);

  protected readonly form = signal<OpenForm | null>(null);
  /** The form last sent: a write's outcome belongs to it, not to one opened since. */
  private readonly sent = signal<OpenForm | null>(null);
  protected readonly formError = computed(() => (this.form() !== null && this.form() === this.sent() ? this.data.error() : null));
  protected readonly pageError = computed(() => (this.formError() === null ? this.data.error() : null));
  protected readonly previewing = signal<CharacterSystemPrompt | null>(null);
  protected readonly importing = signal(false);
  // The templates are read once the import dialog has been asked for, and
  // again each time it is.
  private readonly templatesWanted = signal(false);
  protected readonly templatesQuery = injectPromptTemplates<PromptTemplate>(() => ({ enabled: this.templatesWanted() }));
  protected readonly templates = computed(() => this.templatesQuery.data() ?? NO_TEMPLATES);

  protected openCreate(): void {
    // The server makes a character's first prompt the default.
    this.form.set({ opening: INITIAL_FORM_DATA, editing: null });
  }

  /** The form's failure goes with it; one told on the page stays there. */
  protected closeForm(): void {
    if (this.formError() !== null) this.data.clearError();
    this.form.set(null);
  }

  protected openEdit(prompt: CharacterSystemPrompt): void {
    const { name, content, isDefault } = prompt;
    this.form.set({ opening: { name, content, isDefault }, editing: prompt });
  }

  protected editPreviewed(prompt: CharacterSystemPrompt): void {
    this.previewing.set(null);
    this.openEdit(prompt);
  }

  protected openImport(): void {
    if (this.templatesWanted()) void this.templatesQuery.refetch();
    this.templatesWanted.set(true);
    this.importing.set(true);
  }

  protected startFrom({ name, content }: PromptTemplate): void {
    this.importing.set(false);
    this.form.set({ opening: { name, content, isDefault: false }, editing: null });
  }

  protected save(form: PromptFormData): void {
    const open = this.form();
    this.sent.set(open);
    void this.data.save(form, open?.editing ?? null, () => {
      // Cancel works during a save, so another form may be open by now.
      if (this.form() === open) this.form.set(null);
    });
  }

  protected remove(promptId: string): void {
    void this.data.remove(promptId, () => this.list()?.closeDelete());
  }
}
