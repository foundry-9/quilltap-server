import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { HuggingFaceLookupResult } from '@/lib/image-gen/huggingface-lookup.types';
import { failureCopy, kindCopy } from '@/lib/ui/profiles/lora-copy';

/**
 * The read-out for a queried LoRA source: what HuggingFace declares about a
 * repository, with no judgement on whether it will work here. The port of
 * `LoraQueryResult` (`components/image-profiles/LoraQueryResult.tsx`).
 *
 * The one thing it offers to do is fill in the trigger phrase, since
 * `instance_prompt` is exactly that field. It never touches the Source field.
 */
@Component({
  selector: 'qt-lora-query-result',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @if (refusal(); as failed) {
      <div class="rounded border qt-border-warning qt-bg-surface-alt p-3 space-y-2">
        <p class="qt-text-label-xs">{{ failed.repoId ? 'HuggingFace — ' + failed.repoId : 'HuggingFace' }}</p>
        <p class="qt-text-xs">{{ failureText() }}</p>
        @if (failed.url) {
          <a [href]="failed.url" target="_blank" rel="noopener noreferrer" class="qt-link text-xs">Try the page yourself ↗</a>
        }
      </div>
    } @else if (facts(); as declared) {
      <div class="rounded border qt-border-default qt-bg-surface-alt p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <p class="qt-text-label-xs">HuggingFace says</p>
          <a [href]="declared.url" target="_blank" rel="noopener noreferrer" class="qt-link text-xs">{{ declared.repoId }} ↗</a>
        </div>

        <dl class="space-y-1 qt-text-xs">
          <div class="flex gap-2">
            <dt class="w-28 shrink-0 qt-text-secondary">Trained on</dt>
            <dd>
              {{
                declared.baseModels.length > 0
                  ? declared.baseModels.join(', ')
                  : 'The card names no base model. Whether it suits your chosen model is a matter for the model card.'
              }}
            </dd>
          </div>
          <div class="flex gap-2">
            <dt class="w-28 shrink-0 qt-text-secondary">Nature</dt>
            <dd>{{ nature() }}</dd>
          </div>
          @if (declared.pipelineTag) {
            <div class="flex gap-2">
              <dt class="w-28 shrink-0 qt-text-secondary">Pipeline</dt>
              <dd>{{ declared.pipelineTag }}</dd>
            </div>
          }
          <div class="flex gap-2">
            <dt class="w-28 shrink-0 qt-text-secondary">Weights</dt>
            <dd>
              @if (declared.weightFiles.length === 0) {
                <span class="qt-text-warning">No .safetensors file in the repository — the weights may live elsewhere, or under another name.</span>
              } @else {
                {{ declared.weightFiles.join(', ') }}
                @if (declared.weightFiles.length > 1) {
                  <span class="qt-text-warning">— more than one, so a bare owner/name leaves the choice to your provider. Name the file directly if you have a preference.</span>
                }
              }
            </dd>
          </div>
          @if (declared.gated !== false) {
            <div class="flex gap-2">
              <dt class="w-28 shrink-0 qt-text-secondary">Gated</dt>
              <dd class="qt-text-warning">
                This repository is gated ({{ declared.gated }}); the weights want a HuggingFace token.
                {{
                  supportsPrivateWeightsToken()
                    ? 'The selected model accepts one — see the HuggingFace Token field in the options above.'
                    : 'The selected model has nowhere to put one, so these weights are unlikely to load.'
                }}
              </dd>
            </div>
          }
          @if (standing(); as line) {
            <div class="flex gap-2">
              <dt class="w-28 shrink-0 qt-text-secondary">Standing</dt>
              <dd>{{ line }}</dd>
            </div>
          }
        </dl>

        @if (declared.triggerPhrase; as phrase) {
          <div class="flex flex-wrap items-center gap-2 border-t qt-border-default pt-2">
            <span class="qt-text-xs">Declared trigger phrase: <code>{{ phrase }}</code></span>
            @if (phrase !== currentTriggerPhrase().trim()) {
              <button
                type="button"
                class="qt-button px-2 py-1 qt-button-secondary text-xs"
                (click)="triggerPhraseUsed.emit(phrase)"
              >
                Use it
              </button>
            } @else {
              <span class="qt-text-xs qt-text-success">— already in place.</span>
            }
          </div>
        }

        <p class="qt-text-xs qt-text-secondary">
          This is what the registry declares, and nothing more. Whether these weights agree with your chosen model is between you and your provider — read the card if in doubt.
        </p>
      </div>
    }
  `,
})
export class LoraQueryResult {
  readonly result = input.required<HuggingFaceLookupResult>();
  /** Whether the selected model has anywhere to put a token for gated weights. */
  readonly supportsPrivateWeightsToken = input.required<boolean>();
  /** The row's current trigger phrase, so an identical one is not re-offered. */
  readonly currentTriggerPhrase = input.required<string>();
  readonly triggerPhraseUsed = output<string>();

  protected readonly refusal = computed(() => {
    const result = this.result();
    return result.ok ? null : result;
  });
  protected readonly failureText = computed(() => {
    const refusal = this.refusal();
    return refusal ? failureCopy(refusal) : '';
  });
  protected readonly facts = computed(() => {
    const result = this.result();
    return result.ok ? result.facts : null;
  });
  protected readonly nature = computed(() => {
    const facts = this.facts();
    return facts ? kindCopy(facts) : '';
  });
  protected readonly standing = computed(() => {
    const facts = this.facts();
    if (!facts) return '';
    return [
      facts.likes !== null ? `${facts.likes.toLocaleString()} likes` : null,
      facts.downloads !== null ? `${facts.downloads.toLocaleString()} downloads` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  });
}
