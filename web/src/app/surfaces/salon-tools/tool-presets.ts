import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { buildMountFileItemUrl } from '@/lib/files/mount-file-url';
import { PRESET_NAME_PATTERN, presetSettingsPath, sanitizePresetNameInput } from '@/lib/pascal/tool-presets';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { coerceParamValues, initialParamValues, type ParameterFormValues } from '@/lib/ui/custom-tools/params-form';
import { toolKey, type CustomTool, type ToolPresetPoolResponse } from '@/lib/ui/custom-tools/run-dialog';
import { parseJsonOr } from '@/lib/utils/safe-json';

import { takenChoice } from '../../ui/taken-choice';
import { ToastService } from '../../ui/toast.service';

type Preset = ToolPresetPoolResponse['presets'][number];

/**
 * Values of a custom tool's form set aside in the stores the tool is found
 * in, and dealt back: the port of `ToolPresetsSection`
 * (`components/chat/CustomToolRunDialog.tsx`). The nearest preset of a name
 * wins; a new one goes to the character's own vault unless another store is
 * chosen. Loading is loose: a value lands only where the tool still has a
 * parameter of that name, and the others keep theirs.
 */
@Component({
  selector: 'qt-tool-presets',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section class="rounded-lg qt-border p-5 space-y-4">
      <div>
        <h4 class="text-sm font-medium qt-text">Presets</h4>
        <p class="text-xs qt-text-secondary mt-1">
          A hand you set aside earlier, dealt back on request. They are kept wherever the tool itself might be: the character&rsquo;s vault, their groups&rsquo; stores, the project&rsquo;s, or Quilltap General &mdash; and the nearest one of a name wins. Saving under an existing name in the same store replaces it.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <select #preset class="qt-input text-sm" [attr.aria-label]="'Load a saved preset for ' + tool().title" [disabled]="busy() || presets().length === 0" (change)="load(takenChoice(preset, ''))">
          <option value="">{{ waiting() }}</option>
          @for (one of presets(); track one.name) {
            <option [value]="one.name" [attr.title]="outranks(one)">{{ one.name }} — {{ one.mountName }}</option>
          }
        </select>
        <input
          #name
          type="text"
          class="qt-input text-sm flex-1 min-w-32 font-mono"
          placeholder="preset-name"
          aria-label="Name to save this preset under"
          [value]="presetName()"
          [disabled]="busy()"
          (input)="rename(name)"
        />
        <button type="button" class="qt-button qt-button-secondary" [disabled]="!canSave()" (click)="save()">{{ saving() ? 'Saving…' : 'Save preset' }}</button>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="busy()" (click)="replaced.emit(defaults())">Reset to defaults</button>
      </div>

      @if (stores().length > 0) {
        <div class="flex flex-wrap items-center gap-2">
          <label [attr.for]="storeSelectId()" class="text-xs qt-text-secondary">Save into</label>
          <select #store [id]="storeSelectId()" class="qt-input text-sm" [disabled]="busy()" (change)="pickedStoreId.set(store.value)">
            @for (one of stores(); track one.mountPointId) {
              <option [value]="one.mountPointId" [selected]="one.mountPointId === saveStore()?.mountPointId">{{ one.mountName }}</option>
            }
          </select>
        </div>
      }

      @if (pool.error(); as error) {
        <p class="text-xs qt-text-destructive">{{ wordsOf(error) }}</p>
      }
      @if (unread(); as names) {
        <p class="text-xs qt-text-secondary">Could not look in {{ names }} &mdash; any presets kept there are missing from this list.</p>
      }
    </section>
  `,
})
export class ToolPresets {
  readonly chatId = input.required<string>();
  readonly tool = input.required<CustomTool>();
  /** Whose stores are walked. */
  readonly asCharacterId = input.required<string>();
  readonly values = input.required<ParameterFormValues>();
  readonly disabled = input(false);
  /** Every value at once: a preset dealt back, or the defaults. */
  readonly replaced = output<ParameterFormValues>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected readonly takenChoice = takenChoice;
  protected readonly presetName = signal('');
  protected readonly pickedStoreId = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);

  private readonly key = computed(() => queryKeys.customTools.presets(this.chatId(), this.asCharacterId(), this.tool().name));
  protected readonly pool = injectQuery(() => ({
    queryKey: this.key(),
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      const params = new URLSearchParams({ action: 'presets', tool: this.tool().name, asCharacterId: this.asCharacterId() });
      return apiFetch<ToolPresetPoolResponse>(
        `/api/v1/chats/${encodeURIComponent(this.chatId())}/custom-tools?${params.toString()}`,
        { signal },
      );
    },
    // The files are in stores a person edits: read at each opening of the form.
    refetchOnMount: 'always' as const,
  }));
  protected readonly presets = computed(() => this.pool.data()?.presets ?? []);
  protected readonly stores = computed(() => this.pool.data()?.stores ?? []);
  protected readonly unread = computed(() => (this.pool.data()?.unread ?? []).map((store) => store.mountName).join(', '));
  protected readonly saveStore = computed(() => {
    const stores = this.stores();
    const store = (id: string | null | undefined) => stores.find((one) => one.mountPointId === id);
    return store(this.pickedStoreId()) ?? store(this.tool().vaultMountPointId) ?? stores[0] ?? null;
  });
  protected readonly busy = computed(() => this.disabled() || this.loading() || this.saving());
  protected readonly canSave = computed(() => !this.busy() && this.saveStore() !== null && PRESET_NAME_PATTERN.test(this.presetName()));
  protected readonly defaults = computed(() => initialParamValues(this.tool().parameters));
  protected readonly storeSelectId = computed(() => `custom-tool-${toolKey(this.tool())}-preset-store`);
  protected readonly waiting = computed(() =>
    this.pool.isLoading()
      ? 'Consulting the stores…'
      : this.presets().length === 0
        ? 'No presets yet'
        : this.loading()
          ? 'Dealing it back…'
          : 'Load a preset…',
  );

  protected outranks(preset: Preset): string | null {
    return preset.shadows.length > 0
      ? `Also in ${preset.shadows.map((store) => store.mountName).join(', ')}, which this one outranks`
      : null;
  }

  protected wordsOf(error: unknown): string {
    return apiErrorMessage(error, 'The stores would not list their presets.');
  }

  /** What cannot be in a file's name cannot be typed. */
  protected rename(field: HTMLInputElement): void {
    const name = sanitizePresetNameInput(field.value);
    if (field.value !== name) field.value = name;
    this.presetName.set(name);
  }

  protected async load(name: string): Promise<void> {
    const preset = this.presets().find((one) => one.name === name);
    if (!preset) return;
    this.loading.set(true);
    try {
      const { content } = await apiFetch<{ content: string }>(buildMountFileItemUrl(preset.mountPointId, preset.path));
      const read = parseJsonOr<unknown>(content, undefined);
      if (read === undefined) {
        this.toasts.error(`Preset “${preset.name}” would not read as JSON. It stays as written in ${preset.mountName}.`);
        return;
      }
      if (read === null || typeof read !== 'object' || Array.isArray(read)) {
        this.toasts.error(`Preset “${preset.name}” is not a settings object. It stays as written in ${preset.mountName}.`);
        return;
      }
      const next = { ...this.values() };
      for (const [parameter, { type }] of Object.entries(this.tool().parameters)) {
        const value = (read as Record<string, unknown>)[parameter];
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
        next[parameter] = type === 'boolean' ? Boolean(value) : String(value);
      }
      this.replaced.emit(next);
      // So that saving again files the hand just taken up, under its own name.
      this.presetName.set(preset.name);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The preset could not be read.'));
    } finally {
      this.loading.set(false);
    }
  }

  protected async save(): Promise<void> {
    const store = this.saveStore();
    if (!store || !this.canSave()) return;
    const name = this.presetName();
    const key = this.key();
    this.saving.set(true);
    try {
      await apiFetch(buildMountFileItemUrl(store.mountPointId, presetSettingsPath(this.tool().name, name)), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        // One of the same name is replaced on purpose.
        body: JSON.stringify({ content: JSON.stringify(coerceParamValues(this.tool().parameters, this.values()), null, 2), force: true }),
      });
      this.toasts.success(`Preset “${name}” filed in ${store.mountName}.`);
      void this.queryClient.invalidateQueries({ queryKey: key });
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The preset could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }
}
