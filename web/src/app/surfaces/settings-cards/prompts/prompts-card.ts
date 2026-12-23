import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectPromptTemplates } from '../../../data/profiles';
import { EmptyState } from '../../../ui/empty-state';
import { ErrorAlert } from '../../../ui/error-alert';
import { LoadingState } from '../../../ui/loading-state';
import { SectionHeader } from '../../../ui/section-header';
import { SettingsCard, type SettingsCardAction, type SettingsCardBadge } from '../../../ui/settings-card';
import { PromptFormDialog } from './prompt-form-dialog';
import { PromptPreviewDialog } from './prompt-preview-dialog';
import { EMPTY_PROMPT, type PromptForm, type PromptTemplate } from './prompt-template';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

function formOf(template: PromptTemplate): PromptForm {
  return { name: template.name, description: template.description || '', content: template.content };
}

/**
 * The Prompts card: the sample system prompts, and the operator's own to write,
 * copy and delete. The port of `PromptsTab`, `PromptList`, `PromptCard` and
 * `usePrompts` (`components/settings/prompts/`).
 */
@Component({
  selector: 'qt-prompts-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, ErrorAlert, LoadingState, PromptFormDialog, PromptPreviewDialog, SectionHeader, SettingsCard],
  host: { class: 'block' },
  template: `
    @if (query.isLoading()) {
      <qt-loading-state message="Loading templates..." />
    } @else {
      <div class="space-y-6">
        @if (loadFailure(); as message) {
          <qt-error-alert class="block" [message]="message" retryable (retried)="query.refetch()" />
        }
        @if (success(); as message) {
          <div class="qt-alert-success">{{ message }}</div>
        }
        @if (deleteFailure(); as message) {
          <qt-error-alert class="block" [message]="message" />
        }

        <section>
          <qt-section-header title="Sample Prompts" level="h2" />
          <p class="qt-text-small mb-4">These prompts are provided by Quilltap and cannot be modified. You can preview them or copy them to create your own version.</p>
          @if (samples().length === 0) {
            <qt-empty-state title="No sample prompts available" variant="dashed" />
          } @else {
            <div class="grid gap-4 grid-cols-1 md:grid-cols-2">
              @for (row of samples(); track row.template.id) {
                <qt-settings-card
                  actionsPosition="footer"
                  [title]="row.template.name"
                  [subtitle]="row.template.description || undefined"
                  [badges]="sampleBadge"
                  [actions]="row.actions"
                >
                  @if (row.template.category || row.template.modelHint) {
                    <div class="flex gap-2 flex-wrap">
                      @if (row.template.category; as category) {
                        <span class="qt-badge-secondary">{{ category }}</span>
                      }
                      @if (row.template.modelHint; as hint) {
                        <span class="qt-badge-secondary">{{ hint }}</span>
                      }
                    </div>
                  }
                </qt-settings-card>
              }
            </div>
          }
        </section>

        <section>
          <qt-section-header title="My Prompts" level="h2" actionLabel="Create Prompt" (acted)="create()" />
          <p class="qt-text-small mb-4">Custom prompt templates you've created for reuse across characters and chats.</p>
          @if (own().length === 0) {
            <qt-empty-state
              title="No custom prompts yet"
              description="Create one to build your own reusable prompt templates."
              actionLabel="Create Prompt"
              variant="dashed"
              (acted)="create()"
            />
          } @else {
            <div class="grid gap-4 grid-cols-1 md:grid-cols-2">
              @for (row of own(); track row.template.id) {
                <qt-settings-card
                  actionsPosition="footer"
                  [title]="row.template.name"
                  [subtitle]="row.template.description || undefined"
                  [actions]="row.actions"
                  [deleteConfig]="{
                    confirming: confirmingId() === row.template.id,
                    message: 'Delete this template?',
                    confirmLabel: 'Delete template',
                    deleting: deleter.isPending(),
                  }"
                  (deleteConfirmingChange)="confirmingId.set($event ? row.template.id : null)"
                  (deleteConfirmed)="remove(row.template.id)"
                >
                  @if (row.template.category || row.template.modelHint) {
                    <div class="flex gap-2 flex-wrap">
                      @if (row.template.category; as category) {
                        <span class="qt-badge-secondary">{{ category }}</span>
                      }
                      @if (row.template.modelHint; as hint) {
                        <span class="qt-badge-secondary">{{ hint }}</span>
                      }
                    </div>
                  }
                </qt-settings-card>
              }
            </div>
          }
        </section>

        @if (editing(); as editor) {
          <qt-prompt-form-dialog
            [opening]="editor.form"
            [editing]="editor.id !== null"
            [saving]="saver.isPending()"
            [error]="saveFailure()"
            (submitted)="save($event)"
            (closed)="editing.set(null)"
          />
        }

        @if (previewed(); as template) {
          <qt-prompt-preview-dialog
            [template]="template"
            [justCopied]="copiedId() === template.id"
            (copied)="copyText(template)"
            (copiedAsNew)="copyAsNew(template); previewed.set(null)"
            (closed)="previewed.set(null)"
          />
        }
      </div>
    }
  `,
})
export class PromptsCard {
  private readonly queryClient = inject(QueryClient);

  protected readonly sampleBadge: SettingsCardBadge[] = [{ text: 'Sample', variant: 'info' }];
  protected readonly query = injectPromptTemplates<PromptTemplate>();
  protected readonly loadFailure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'Failed to fetch templates') : null;
  });

  /** The prompt being written: an existing one's id, or null for a new one. */
  protected readonly editing = signal<{ id: string | null; form: PromptForm } | null>(null);
  protected readonly previewed = signal<PromptTemplate | null>(null);
  protected readonly confirmingId = signal<string | null>(null);
  /** The prompt whose text was put on the clipboard a moment ago. */
  protected readonly copiedId = signal<string | null>(null);
  /** Said for three seconds after something worked. */
  protected readonly success = signal<string | null>(null);
  private successTimer: ReturnType<typeof setTimeout> | undefined;
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly rows = computed(() =>
    (this.query.data() ?? []).map((template) => ({ template, actions: this.actionsOf(template) })),
  );
  protected readonly samples = computed(() => this.rows().filter((row) => row.template.isBuiltIn));
  protected readonly own = computed(() => this.rows().filter((row) => !row.template.isBuiltIn));

  protected readonly saver = injectMutation(() => ({
    mutationFn: async ({ id, form }: { id: string | null; form: PromptForm }) => {
      const { template } = await apiFetch<{ template?: PromptTemplate }>(
        id ? `/api/v1/prompt-templates/${id}` : '/api/v1/prompt-templates',
        {
          method: id ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form),
        },
      );
      // An answer without the row is a failure, not a quiet success.
      if (!template) throw new Error('No data returned from server');
    },
    onSuccess: () => this.refresh(),
    onError: (error: Error) => console.error('Failed to save prompt template', { error: apiErrorMessage(error, 'Operation failed') }),
  }));
  protected readonly saveFailure = computed(() => {
    const error = this.saver.error();
    return error ? apiErrorMessage(error, 'Failed to save template') : null;
  });
  protected readonly deleter = injectMutation(() => ({
    mutationFn: (id: string) => apiFetch(`/api/v1/prompt-templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => this.refresh(),
    onError: (error: Error) => console.error('Failed to delete prompt template', { error: apiErrorMessage(error, 'Operation failed') }),
  }));
  protected readonly deleteFailure = computed(() => {
    const error = this.deleter.error();
    return error ? apiErrorMessage(error, 'Failed to delete template') : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.successTimer);
      clearTimeout(this.copiedTimer);
    });
  }

  protected create(): void {
    this.openEditor(null, EMPTY_PROMPT);
  }

  protected copyAsNew(template: PromptTemplate): void {
    this.openEditor(null, { ...formOf(template), name: `${template.name} (Copy)` });
  }

  protected async save(form: PromptForm): Promise<void> {
    const id = this.editing()?.id ?? null;
    try {
      await this.saver.mutateAsync({ id, form });
      this.editing.set(null);
      this.say(id ? 'Template updated successfully' : 'Template created successfully');
    } catch {
      // Said in the editor, which stays open.
    }
  }

  protected async remove(id: string): Promise<void> {
    try {
      await this.deleter.mutateAsync(id);
      this.confirmingId.set(null);
      this.say('Template deleted successfully');
    } catch {
      // Said above the lists.
    }
  }

  protected async copyText(template: PromptTemplate): Promise<void> {
    try {
      await navigator.clipboard.writeText(template.content);
      this.copiedId.set(template.id);
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => this.copiedId.set(null), 2000);
    } catch (error) {
      console.error('Failed to copy to clipboard', { error: getErrorMessage(error) });
    }
  }

  private actionsOf(template: PromptTemplate): SettingsCardAction[] {
    const actions: SettingsCardAction[] = [
      { label: 'Preview', run: () => this.previewed.set(template), variant: 'secondary' },
      { label: this.copiedId() === template.id ? 'Copied!' : 'Copy', run: () => void this.copyText(template), variant: 'secondary' },
      { label: 'Copy as New', run: () => this.copyAsNew(template), variant: 'secondary' },
    ];
    if (!template.isBuiltIn) {
      actions.push({ label: 'Edit', run: () => this.openEditor(template.id, formOf(template)), variant: 'secondary' });
    }
    return actions;
  }

  private openEditor(id: string | null, form: PromptForm): void {
    // A new sitting starts clean of the last one's refusal.
    this.saver.reset();
    this.editing.set({ id, form });
  }

  private say(message: string): void {
    this.success.set(message);
    clearTimeout(this.successTimer);
    this.successTimer = setTimeout(() => this.success.set(null), 3000);
  }

  private refresh(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.promptTemplates.all });
  }
}
