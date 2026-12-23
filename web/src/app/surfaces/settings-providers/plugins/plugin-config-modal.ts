import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { ConfigField } from '@/lib/ui/plugins';

import { draftOf } from '../../../data/draft';
import { ErrorAlert } from '../../../ui/error-alert';
import { FormActions } from '../../../ui/form-actions';
import { Modal, ModalFooter } from '../../../ui/modal';
import { ToastService } from '../../../ui/toast.service';
import { NumberText } from '../number-text';

interface PluginConfigAnswer {
  configSchema: ConfigField[];
  config: Record<string, unknown>;
}

const NO_CONFIG: Record<string, unknown> = {};
const NO_FIELDS: ConfigField[] = [];

/**
 * A plugin's settings, a form drawn from the schema in its manifest: the port
 * of `PluginConfigModal` (`components/settings/plugins/PluginConfigModal.tsx`).
 * The caller mounts it per opening.
 */
@Component({
  selector: 'qt-plugin-config-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, FormActions, Modal, ModalFooter, NumberText],
  host: { class: 'contents' },
  template: `
    <!-- React does not guard this form: a stray click closes it unasked. -->
    <qt-modal [title]="pluginTitle() + ' Settings'" maxWidth="lg" [dirty]="false" (closed)="closed.emit()">
      @if (query.isLoading()) {
        <div class="qt-loading-state">
          <div class="flex items-center gap-3">
            <div class="h-5 w-5 animate-spin rounded-full border-2 qt-border-primary border-r-transparent"></div>
            <span class="qt-text-small">Loading configuration...</span>
          </div>
        </div>
      } @else if (error(); as message) {
        <qt-error-alert [message]="message" />
      } @else if (fields().length === 0) {
        <div class="text-center py-8">
          <p class="qt-text-small">This plugin has no configurable settings.</p>
        </div>
      } @else {
        <div class="space-y-4">
          @for (row of fields(); track row.field.key) {
            @let field = row.field;
            <div class="space-y-1">
              @if (field.type !== 'boolean') {
                <label [attr.for]="field.key" class="block qt-text-label">
                  {{ field.label }}
                  @if (field.required) {
                    <span class="qt-text-destructive ml-1">*</span>
                  }
                </label>
              }
              @switch (field.type) {
                @case ('textarea') {
                  <textarea
                    #area
                    rows="5"
                    class="qt-input w-full min-h-[100px] font-mono text-sm"
                    [id]="field.key"
                    [attr.placeholder]="field.description ?? null"
                    [value]="row.text"
                    (input)="set(field.key, area.value)"
                  ></textarea>
                }
                @case ('number') {
                  <input
                    #amount
                    type="number"
                    class="qt-input w-full"
                    [id]="field.key"
                    [attr.min]="field.min ?? null"
                    [attr.max]="field.max ?? null"
                    [qtNumberText]="row.text"
                    (input)="set(field.key, amount.value ? +amount.value : undefined)"
                  />
                }
                @case ('boolean') {
                  <label class="flex items-center gap-2 cursor-pointer">
                    <input
                      #tick
                      type="checkbox"
                      class="qt-checkbox"
                      [id]="field.key"
                      [checked]="row.checked"
                      (change)="set(field.key, tick.checked)"
                    />
                    <span class="qt-text-small">{{ field.description || 'Enable' }}</span>
                  </label>
                }
                @case ('select') {
                  <select #choice class="qt-select" [id]="field.key" (change)="set(field.key, choice.value)">
                    <option value="" [selected]="row.text === ''">Select...</option>
                    @for (option of row.options; track option.value) {
                      <option [value]="option.value" [selected]="option.value === row.text">{{ option.label }}</option>
                    }
                  </select>
                }
                @default {
                  <input
                    #box
                    class="qt-input w-full"
                    [type]="field.type"
                    [id]="field.key"
                    [attr.placeholder]="field.description ?? null"
                    [value]="row.text"
                    (input)="set(field.key, box.value)"
                  />
                }
              }
              @if (field.description && field.type !== 'boolean') {
                <p class="qt-text-small qt-text-secondary">{{ field.description }}</p>
              }
            </div>
          }
        </div>
      }

      <ng-container qtModalFooter>
        <qt-form-actions
          submitLabel="Save"
          [loading]="saver.isPending()"
          [disabled]="query.isLoading()"
          (cancelled)="closed.emit()"
          (submitted)="save()"
        />
      </ng-container>
    </qt-modal>
  `,
})
export class PluginConfigModal {
  /** Plugin name (e.g., `qtap-plugin-curl`). */
  readonly pluginName = input.required<string>();
  readonly pluginTitle = input.required<string>();
  /** The settings were saved. */
  readonly saved = output<void>();
  readonly closed = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.plugins.config(this.pluginName()),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<PluginConfigAnswer>(`/api/v1/plugins/${encodeURIComponent(this.pluginName())}?action=get-config`, { signal }),
  }));
  protected readonly saver = injectMutation(() => ({
    mutationFn: (config: Record<string, unknown>) =>
      apiFetch(`/api/v1/plugins/${encodeURIComponent(this.pluginName())}?action=set-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config }),
      }),
  }));

  /** The form drafts the stored config; a refetch never overwrites an edit. */
  private readonly draft = draftOf<Record<string, unknown>>(() => this.query.data()?.config ?? NO_CONFIG);
  protected readonly error = signal<string | null>(null);

  protected readonly fields = computed(() =>
    (this.query.data()?.configSchema ?? NO_FIELDS).map((field) => {
      const value = this.draft.value()[field.key];
      // A text box shows only what is stored; the others start at the schema's default.
      const shown = field.type === 'number' || field.type === 'select' ? (value ?? field.default ?? '') : value || '';
      return {
        field,
        text: String(shown),
        checked: Boolean(value ?? field.default),
        options: (field.options ?? []).map((option) => ({ label: option.label, value: String(option.value) })),
      };
    }),
  );

  constructor() {
    effect(() => {
      const error = this.query.error();
      if (error) this.error.set(error.message || 'Failed to load configuration');
    });
  }

  protected set(key: string, value: unknown): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
  }

  protected async save(): Promise<void> {
    this.error.set(null);
    const config = this.draft.value();
    const pluginName = this.pluginName();
    try {
      await this.saver.mutateAsync(config);
      // Seed the cached config again, so reopening within the stale time shows
      // (and could save again) what was saved, not the values before it.
      this.queryClient.setQueryData<PluginConfigAnswer>(
        queryKeys.plugins.config(pluginName),
        (previous) => previous && { ...previous, config },
      );
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.plugins.config(pluginName) });
      this.toasts.success('Configuration saved successfully');
      this.saved.emit();
      this.closed.emit();
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to save configuration');
      console.error('Failed to save plugin config', { pluginName, error: message });
      this.error.set(message);
      this.toasts.error(message);
    }
  }
}
