import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { ImageLoraSpec } from '@quilltap/plugin-sdk';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { imageLoras, withImageLoras, withImageParameter } from '@/lib/ui/profiles/image-form';

import { ErrorAlert } from '../../../ui/error-alert';
import { ProviderOptionsPanel, type ProviderOptionChange } from '../../../ui/provider-options-panel';
import { injectImageOptionsSchema } from '../../generate-image/image-options-schema';
import { LoraListEditor } from './lora-list-editor';

/**
 * The image profile's own fields: the model's options (the plugin's schema
 * through the shared `qt-provider-options-panel`; a plugin that declares none
 * shows none), the LoRA adapters a model takes, and the Concierge's uncensored
 * flag.
 *
 * The schema is the plugin's answer for this model, so it is read again
 * whenever the provider or model changes, and once more when a live model list
 * lands. A failed read says so, with Retry.
 */
@Component({
  selector: 'qt-image-profile-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, LoraListEditor, ProviderOptionsPanel],
  host: { class: 'block space-y-4' },
  template: `
    @if (failure(); as message) {
      <div><qt-error-alert [message]="message" retryable (retried)="options.refetch()" /></div>
    } @else if (schema(); as shown) {
      <qt-provider-options-panel
        [schema]="shown"
        [parameters]="parameters()"
        [fetchedModels]="availableModels()"
        [modelName]="modelName()"
        (parameterSet)="setParameter($event)"
      />
    }

    <!-- LoRA adapters: only where this provider and model declare support. -->
    @if (loraSupport(); as support) {
      <qt-lora-list-editor
        [support]="support"
        [loras]="loras()"
        [hfToken]="hfToken()"
        (lorasChanged)="setLoras($event)"
      />
    } @else if (lorasUnsent()) {
      <div role="status" class="qt-alert-warning">
        This profile keeps {{ loras().length === 1 ? 'a LoRA adapter' : loras().length + ' LoRA adapters' }}, but
        Quilltap has no means of presenting {{ loras().length === 1 ? 'it' : 'them' }} to this model, and pictures will
        be painted without. Nothing is discarded: engage a model that accepts adapters and
        {{ loras().length === 1 ? 'it resumes its post' : 'they resume their posts' }}.
      </div>
    }

    <div class="flex items-center gap-2">
      <input
        #dangerous
        type="checkbox"
        id="isDangerousCompatible"
        class="qt-checkbox"
        [checked]="dangerousCompatible()"
        (change)="dangerousCompatibleChanged.emit(dangerous.checked)"
      />
      <label for="isDangerousCompatible" class="text-sm">
        Uncensored-compatible (suitable for dangerous/sensitive content routing)
      </label>
    </div>
  `,
})
export class ImageProfileFields {
  /** The provider the options are asked for (a legacy name already resolved). */
  readonly provider = input.required<string>();
  readonly modelName = input.required<string>();
  readonly parameters = input.required<Record<string, unknown>>();
  readonly dangerousCompatible = input.required<boolean>();
  /** The models the model field lists, for an options schema that names them. */
  readonly availableModels = input.required<string[]>();

  readonly parametersChanged = output<Record<string, unknown>>();
  readonly dangerousCompatibleChanged = output<boolean>();

  protected readonly options = injectImageOptionsSchema(() => ({ provider: this.provider(), modelName: this.modelName() }));
  protected readonly schema = computed(() => this.options.data()?.optionsSchema ?? null);
  protected readonly loraSupport = computed(() => this.options.data()?.loraSupport ?? null);
  protected readonly loras = computed(() => imageLoras(this.parameters()));
  /**
   * The profile holds adapters and this model's own answer declares no support,
   * so every request leaves them out. A placeholder is the last model's answer.
   */
  protected readonly lorasUnsent = computed(
    () =>
      this.modelName() !== '' &&
      this.options.isSuccess() &&
      !this.options.isPlaceholderData() &&
      this.loraSupport() === null &&
      this.loras().length > 0,
  );
  protected readonly hfToken = computed(() => {
    const token = this.parameters()['hf_api_token'];
    return typeof token === 'string' ? token : undefined;
  });
  protected readonly failure = computed(() =>
    this.options.isError()
      ? `The provider's bill of image options could not be fetched (${apiErrorMessage(this.options.error(), 'the server did not answer')}).`
      : null,
  );

  protected setParameter({ key, value }: ProviderOptionChange): void {
    this.parametersChanged.emit(withImageParameter(this.parameters(), key, value));
  }

  protected setLoras(loras: ImageLoraSpec[]): void {
    this.parametersChanged.emit(withImageLoras(this.parameters(), loras));
  }
}
