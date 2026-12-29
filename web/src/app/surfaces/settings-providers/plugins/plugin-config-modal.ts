import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChildren,
} from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { STORED_SECRET_PLACEHOLDER } from '@/lib/plugins/stored-secret';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { isSecretField, replacementStart, secretFieldState, type ConfigField } from '@/lib/ui/plugins';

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
 * A plugin's settings, a form drawn from the schema in its manifest.
 *
 * A field the schema marks as secret, or as a password, is masked as it is
 * typed, with Show and Hide. Once saved it never comes back: the server answers
 * a placeholder in its place, and the form draws a sealed box with Replace.
 * Saved untouched, the placeholder goes back and the stored value stands;
 * Replace opens an ordinary box, and Keep Stored puts the placeholder back.
 *
 * The caller mounts it per opening.
 */
@Component({
  selector: 'qt-plugin-config-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, FormActions, Modal, ModalFooter, NumberText],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="pluginTitle() + ' Settings'" maxWidth="lg" [dirty]="draft.dirty()" (closed)="closed.emit()">
      @if (query.isPending()) {
        <div class="qt-loading-state">
          <div class="flex items-center gap-3">
            <div class="qt-spinner"></div>
            <span class="qt-text-small">Loading configuration...</span>
          </div>
        </div>
      } @else if (loadError(); as reason) {
        <qt-error-alert [message]="reason" retryable (retried)="query.refetch()" />
      } @else {
        @if (saveError(); as message) {
          <qt-error-alert [message]="message" rootClass="mb-4" />
        }
        @if (fields().length === 0) {
          <div class="text-center py-8">
            <p class="qt-text-small">This plugin has no configurable settings.</p>
          </div>
        } @else {
          <div class="space-y-4">
            @for (row of fields(); track row.field.key) {
              @let field = row.field;
              <div #fieldRow class="space-y-1" [attr.data-field]="field.key">
                @if (field.type !== 'boolean' || row.state !== 'open') {
                  <div class="flex items-center justify-between gap-2">
                    <label [attr.for]="field.key" class="block qt-text-label">
                      {{ field.label }}@if (field.required) {<span class="qt-text-destructive ml-1">*</span>}
                    </label>
                    <div class="flex items-center gap-2">
                      @if (row.state === 'stored') {
                        <button
                          type="button"
                          class="qt-button qt-button-ghost qt-button-sm"
                          [attr.aria-label]="'Replace ' + field.label"
                          (click)="replace(field)"
                        >
                          Replace
                        </button>
                      } @else {
                        @if (row.secret) {
                          <button
                            type="button"
                            class="qt-button qt-button-ghost qt-button-sm"
                            [attr.aria-label]="(row.masked ? 'Show ' : 'Hide ') + field.label"
                            (click)="reveal(field.key, row.masked)"
                          >
                            {{ row.masked ? 'Show' : 'Hide' }}
                          </button>
                        }
                        @if (row.state === 'replacing') {
                          <button
                            type="button"
                            class="qt-button qt-button-ghost qt-button-sm"
                            [attr.aria-label]="'Keep the stored ' + field.label"
                            (click)="keepStored(field.key)"
                          >
                            Keep Stored
                          </button>
                        }
                      }
                    </div>
                  </div>
                }
                @switch (row.state === 'stored' || (row.masked && !row.oneLine) ? 'sealed' : field.type) {
                  @case ('sealed') {
                    <!-- A stored secret is not sent to the page, so there is nothing to show; and only a one-line
                         box can mask what is typed in it, so a larger one that is hidden is drawn sealed too. -->
                    <input type="password" class="qt-input w-full" [id]="field.key" value="masked" readonly autocomplete="off" />
                  }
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
                      [type]="row.masked ? 'password' : field.type === 'password' ? 'text' : field.type"
                      [attr.autocomplete]="row.secret ? 'off' : null"
                      [id]="field.key"
                      [attr.placeholder]="field.description ?? null"
                      [value]="row.text"
                      (input)="set(field.key, box.value)"
                    />
                  }
                }
                @if (row.state === 'stored') {
                  <p class="qt-text-small qt-text-secondary">
                    A value is already under lock and key here, and the House does not show it twice. Press Replace to
                    supply a new one.
                  </p>
                } @else if (row.state === 'replacing') {
                  <p class="qt-text-small qt-text-secondary">
                    Whatever you save here supplants the stored value entire. Press Keep Stored to leave it undisturbed.
                  </p>
                }
                @if (field.description && field.type !== 'boolean') {
                  <p class="qt-text-small qt-text-secondary">{{ field.description }}</p>
                }
              </div>
            }
          </div>
        }
      }

      <ng-container qtModalFooter>
        <qt-form-actions
          submitLabel="Save"
          [loading]="saver.isPending()"
          [disabled]="!query.data()"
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
  private readonly injector = inject(Injector);
  /** Each field's row, by which a field's box is found (the modal draws its content outside this host). */
  private readonly fieldRows = viewChildren<ElementRef<HTMLElement>>('fieldRow');

  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.plugins.config(this.pluginName()),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<PluginConfigAnswer>(`/api/v1/plugins/${encodeURIComponent(this.pluginName())}?action=get-config`, { signal }),
  }));
  protected readonly saver = injectMutation(() => ({
    mutationFn: (config: Record<string, unknown>) =>
      apiFetch<{ config?: Record<string, unknown> }>(`/api/v1/plugins/${encodeURIComponent(this.pluginName())}?action=set-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config }),
      }),
  }));

  /** The form drafts the stored config; a refetch never overwrites an edit. */
  protected readonly draft = draftOf<Record<string, unknown>>(() => this.query.data()?.config ?? NO_CONFIG);
  /** Why there are no settings to show. The empty form in their place would be saved over what is stored. */
  protected readonly loadError = computed(() =>
    this.query.isError() && !this.query.data() ? apiErrorMessage(this.query.error(), 'Failed to load configuration') : null,
  );
  protected readonly saveError = signal<string | null>(null);

  /** The secret fields whose Show or Hide was pressed, and which it was. */
  private readonly revealed = signal<Record<string, boolean>>({});

  protected readonly fields = computed(() => {
    const answered = this.query.data()?.config ?? NO_CONFIG;
    return (this.query.data()?.configSchema ?? NO_FIELDS).map((field) => {
      const value = this.draft.value()[field.key];
      const state = secretFieldState(value, answered[field.key]);
      const secret = field.type !== 'boolean' && isSecretField(field);
      const oneLine = !['textarea', 'number', 'select'].includes(field.type);
      // A box that cannot mask typing opens unmasked. What it holds is being typed here, or is
      // the plugin's own default: a stored secret never reaches the page (it is `stored`).
      const opensUnmasked = !oneLine;
      // A text box shows only what is stored; the others start at the schema's default.
      const shown = field.type === 'number' || field.type === 'select' ? (value ?? field.default ?? '') : value || '';
      return {
        field,
        state,
        secret,
        oneLine,
        masked: secret && state !== 'stored' && !(this.revealed()[field.key] ?? opensUnmasked),
        text: state === 'stored' ? '' : String(shown),
        checked: state !== 'stored' && Boolean(value ?? field.default),
        options: (field.options ?? []).map((option) => ({ label: option.label, value: String(option.value) })),
      };
    });
  });

  protected reveal(key: string, shown: boolean): void {
    this.revealed.update((revealed) => ({ ...revealed, [key]: shown }));
  }

  /** Open a stored secret's box for a new value. Nothing is lost until Save. */
  protected replace(field: ConfigField): void {
    this.put(field.key, replacementStart(field));
  }

  /** Put the placeholder back: saved so, the stored value stands. */
  protected keepStored(key: string): void {
    this.put(key, STORED_SECRET_PLACEHOLDER);
  }

  /**
   * Set a secret field's draft, forget an earlier Show or Hide, and move the
   * focus to the box that takes the pressed button's place.
   */
  private put(key: string, value: unknown): void {
    this.set(key, value);
    this.revealed.update(({ [key]: _forgotten, ...rest }) => rest);
    afterNextRender(() => this.boxOf(key)?.focus(), { injector: this.injector });
  }

  /** A field's box: the control in the row drawn for that key. */
  private boxOf(key: string): HTMLElement | null | undefined {
    const row = this.fieldRows().find((one) => one.nativeElement.dataset['field'] === key);
    return row?.nativeElement.querySelector<HTMLElement>('input, textarea, select');
  }

  protected set(key: string, value: unknown): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
  }

  protected async save(): Promise<void> {
    // Nothing was read, so there is nothing to save: the draft is empty.
    if (!this.query.data()) return;
    this.saveError.set(null);
    const config = this.draft.value();
    const pluginName = this.pluginName();
    try {
      const answer = await this.saver.mutateAsync(config);
      // Seed the cached config again, so reopening within the stale time shows
      // (and could save again) what was saved, not the values before it. The
      // seed is the server's answer, never the draft: a secret typed here is
      // sent once and not kept on the page.
      this.queryClient.setQueryData<PluginConfigAnswer>(
        queryKeys.plugins.config(pluginName),
        (previous) => previous && { ...previous, config: answer.config ?? NO_CONFIG },
      );
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.plugins.config(pluginName) });
      this.toasts.success('Configuration saved successfully');
      this.saved.emit();
      this.closed.emit();
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to save configuration');
      console.error('Failed to save plugin config', { pluginName, error: message });
      this.saveError.set(message);
      this.toasts.error(message);
    }
  }
}
