import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { INITIAL_FORM_DATA, templatePayload, templateToFormData, type RoleplayTemplate, type TemplateFormData } from '@/lib/ui/roleplay-templates/template-form';

import { injectChatSettings, injectChatSettingsMutation } from '../../../data/chat-settings';
import { injectRoleplayTemplates } from '../../../data/profiles';
import { SettingsCard, type SettingsCardAction, type SettingsCardBadge } from '../../../ui/settings-card';
import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';
import { TemplateFormDialog } from './template-form-dialog';
import { TemplatePreviewDialog } from './template-preview-dialog';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

/**
 * The Roleplay Templates card: which template a new chat starts with, the
 * built-in ones to copy, and the operator's own to write.
 */
@Component({
  selector: 'qt-roleplay-templates-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsCard, TemplateFormDialog, TemplatePreviewDialog, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    @if (query.isLoading()) {
      <div class="qt-loading-state">
        <div class="qt-text-secondary">Loading templates...</div>
      </div>
    } @else {
      <div class="space-y-6">
        @if (failure(); as message) {
          <div class="qt-alert-error">{{ message }}</div>
        }
        @if (success(); as message) {
          <div class="qt-alert-success">{{ message }}</div>
        }

        <section class="border qt-border-default rounded-lg p-4 qt-bg-card">
          <h2 class="qt-heading-4 mb-2">Default Template</h2>
          <p class="qt-text-small mb-4">
            This template will be applied to all new chats by default. You can override it per-character or per-chat.
          </p>
          <qt-with-chat-settings>
            <ng-template qtChatSettingsLoaded>
              <div class="flex flex-wrap items-end gap-3">
                <div class="flex-1 min-w-[200px] max-w-md">
                  <label class="qt-label mb-1" [attr.for]="id">Template for New Chats</label>
                  <select
                    class="qt-select"
                    [id]="id"
                    [qtValue]="defaultId() ?? ''"
                    [disabled]="settings.saving()"
                    (qtValueChange)="chooseDefault($event || null)"
                  >
                    <option value="">None (no formatting template)</option>
                    @for (template of templates(); track template.id) {
                      <option [value]="template.id">{{ template.name }}{{ template.isBuiltIn ? ' (Built-in)' : '' }}</option>
                    }
                  </select>
                </div>
                @if (settings.saving()) {
                  <span class="qt-text-small">Saving...</span>
                }
              </div>
            </ng-template>
          </qt-with-chat-settings>
        </section>

        <section>
          <h2 class="qt-heading-3 mb-2">Built-in Templates</h2>
          <p class="qt-text-small mb-4">
            These templates are provided by Quilltap and cannot be modified. You can copy them to create your own version.
          </p>
          @if (builtIn().length === 0) {
            <div class="qt-text-small border border-dashed qt-border-default rounded-lg p-4">
              No built-in templates available.
            </div>
          } @else {
            <div class="grid gap-4 grid-cols-1 md:grid-cols-2">
              @for (row of builtIn(); track row.template.id) {
                <qt-settings-card
                  actionsPosition="footer"
                  [title]="row.template.name"
                  [subtitle]="row.template.description || undefined"
                  [badges]="builtInBadge"
                  [actions]="row.actions"
                />
              }
            </div>
          }
        </section>

        <section>
          <div class="flex items-center justify-between mb-4">
            <div>
              <h2 class="qt-heading-3">My Templates</h2>
              <p class="qt-text-small mt-1">
                Custom templates you&apos;ve created for your roleplay sessions.
              </p>
            </div>
            <button type="button" class="qt-button-primary" (click)="create()">Create Template</button>
          </div>
          @if (own().length === 0) {
            <div class="qt-text-small border border-dashed qt-border-default rounded-lg p-4">
              No custom templates yet. Create one to define your own roleplay formatting style.
            </div>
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
                    deleting: busy(),
                  }"
                  (deleteConfirmingChange)="confirmingId.set($event ? row.template.id : null)"
                  (deleteConfirmed)="remove(row.template.id)"
                />
              }
            </div>
          }
        </section>

        @if (editor(); as editor) {
          <qt-template-form-dialog
            [opening]="editor.form"
            [editing]="editor.id !== null"
            [saving]="busy()"
            [error]="saveError()"
            (submitted)="save($event)"
            (closed)="closeEditor()"
          />
        }

        @if (previewed(); as template) {
          <qt-template-preview-dialog
            [template]="template"
            (copied)="copy(template); previewed.set(null)"
            (closed)="previewed.set(null)"
          />
        }
      </div>
    }
  `,
})
export class RoleplayTemplatesCard {
  private readonly queryClient = inject(QueryClient);

  protected readonly id = fieldId();
  protected readonly builtInBadge: SettingsCardBadge[] = [{ text: 'Built-in', variant: 'info' }];
  protected readonly query = injectRoleplayTemplates<RoleplayTemplate>();
  protected readonly templates = computed(() => this.query.data() ?? []);
  protected readonly builtIn = computed(() =>
    this.templates()
      .filter((template) => template.isBuiltIn)
      .map((template) => ({ template, actions: this.actionsOf(template, 'Copy as New', () => this.copy(template)) })),
  );
  protected readonly own = computed(() =>
    this.templates()
      .filter((template) => !template.isBuiltIn)
      .map((template) => ({ template, actions: this.actionsOf(template, 'Edit', () => this.change(template)) })),
  );

  private readonly row = injectChatSettings();
  protected readonly settings = injectChatSettingsMutation();
  protected readonly defaultId = computed(() => this.row.data()?.defaultRoleplayTemplateId ?? null);

  /** The template being written: an existing one's id, or null for a new one. */
  protected readonly editor = signal<{ id: string | null; form: TemplateFormData } | null>(null);
  protected readonly saveError = signal<string | null>(null);
  protected readonly previewed = signal<RoleplayTemplate | null>(null);
  protected readonly confirmingId = signal<string | null>(null);
  protected readonly failure = signal<string | null>(null);
  /** Said for three seconds after something worked. */
  protected readonly success = signal<string | null>(null);
  private successTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly saver = injectMutation(() => ({
    mutationFn: ({ id, form }: { id: string | null; form: TemplateFormData }) =>
      apiFetch(id ? `/api/v1/roleplay-templates/${id}` : '/api/v1/roleplay-templates', {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(templatePayload(form)),
      }),
    onSuccess: () => this.refresh(),
  }));
  private readonly deleter = injectMutation(() => ({
    mutationFn: (id: string) => apiFetch(`/api/v1/roleplay-templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => this.refresh(),
  }));
  protected readonly busy = computed(() => this.saver.isPending() || this.deleter.isPending());

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.successTimer));
  }

  protected async chooseDefault(defaultRoleplayTemplateId: string | null): Promise<void> {
    this.failure.set(null);
    const saved = await this.settings.save(
      { defaultRoleplayTemplateId },
      { failure: 'Failed to update default template' },
    );
    if (saved) this.say('Default template updated successfully');
  }

  protected create(): void {
    this.openEditor(null, INITIAL_FORM_DATA);
  }

  protected change(template: RoleplayTemplate): void {
    this.openEditor(template.id, templateToFormData(template, template.name));
  }

  protected copy(template: RoleplayTemplate): void {
    this.openEditor(null, templateToFormData(template, `${template.name} (Copy)`));
  }

  protected closeEditor(): void {
    this.saveError.set(null);
    this.editor.set(null);
  }

  protected async save(form: TemplateFormData): Promise<void> {
    const id = this.editor()?.id ?? null;
    this.saveError.set(null);
    try {
      await this.saver.mutateAsync({ id, form });
      this.closeEditor();
      this.say(id ? 'Template updated successfully' : 'Template created successfully');
    } catch (error) {
      // The editor stays open, so the refusal is said there.
      const message = apiErrorMessage(error, 'An error occurred');
      this.saveError.set(message);
      console.error('Error saving roleplay template', { error: message });
    }
  }

  protected async remove(id: string): Promise<void> {
    this.failure.set(null);
    try {
      await this.deleter.mutateAsync(id);
      this.confirmingId.set(null);
      this.say('Template deleted successfully');
    } catch (error) {
      const message = apiErrorMessage(error, 'An error occurred');
      this.failure.set(message);
      console.error('Error deleting roleplay template', { error: message });
    }
  }

  private actionsOf(template: RoleplayTemplate, label: string, run: () => void): SettingsCardAction[] {
    return [
      { label: 'Preview', run: () => this.previewed.set(template), variant: 'secondary' },
      { label, run, variant: 'secondary' },
    ];
  }

  private openEditor(id: string | null, form: TemplateFormData): void {
    this.saveError.set(null);
    this.editor.set({ id, form });
  }

  private say(message: string): void {
    this.success.set(message);
    clearTimeout(this.successTimer);
    this.successTimer = setTimeout(() => this.success.set(null), 3000);
  }

  private refresh(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.roleplayTemplates.all });
  }
}
