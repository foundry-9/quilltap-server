import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { ImageLoraSpec, ImageLoraSupport } from '@quilltap/plugin-sdk';

import type { HuggingFaceLookupResult } from '@/lib/image-gen/huggingface-lookup.types';
import { extractHuggingFaceRepoId } from '@/lib/image-gen/huggingface-repo-id';
import { clampLoraScale, resolveLoraScaleBounds } from '@/lib/image-gen/lora-scale';
import { loraStandings } from '@/lib/image-gen/lora-standing';
import { apiFetch } from '@/lib/query/fetcher';
import { sourceHint, sourcePlaceholder } from '@/lib/ui/profiles/lora-copy';

import { LoraQueryResult } from './lora-query-result';

/** Per-row lookup state, keyed by row index. */
interface RowQuery {
  loading: boolean;
  result: HuggingFaceLookupResult | null;
}

/**
 * The LoRA list of an image profile, shown only where the provider and model
 * take adapters (the host resolves that server-side).
 *
 * Rows write straight into `parameters.loras` in the canonical
 * `{ source, scale, triggerPhrase }` shape. Over-cap rows (a profile saved
 * against a four-adapter model, then pointed at a one-adapter model) are
 * flagged, not deleted, and so are rows whose source is a kind the model does
 * not take: switching the model back must lose nothing. The request builder
 * leaves out the same rows, by the same `loraStandings`.
 *
 * Each row can Query its source against HuggingFace. That is a read-out, not
 * a gate: it never blocks saving and never rewrites the Source field. A stale
 * answer is worse than none, so a row's result is cleared the moment its
 * source is edited.
 */
@Component({
  selector: 'qt-lora-list-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LoraQueryResult],
  host: { class: 'block space-y-4 border-t qt-border-default pt-4' },
  template: `
    <div>
      <h3 class="text-sm qt-text-primary">LoRA Adapters (Optional)</h3>
      <p class="qt-text-xs mt-1">
        Adapters are applied in the order listed. {{ hint() }} This model accepts
        {{ max() === 1 ? 'a single adapter' : 'up to ' + max() + ' adapters' }}.
      </p>
    </div>

    @if (loras().length === 0) {
      <p class="qt-text-xs">No adapters attached — the model generates in its own native manner.</p>
    }

    @for (row of rows(); track $index; let index = $index) {
      <div class="space-y-2 rounded border p-3" [class]="row.standing === 'sent' ? 'qt-border-default' : 'qt-border-warning'">
        <div class="flex items-center justify-between gap-2">
          <span class="qt-text-label-xs">Adapter {{ index + 1 }}{{ row.lora.label ? ' — ' + row.lora.label : '' }}</span>
          <button type="button" class="qt-button px-2 py-1 qt-button-secondary text-xs" (click)="remove(index)">Remove</button>
        </div>

        @if (row.standing === 'wrong-source') {
          <p class="qt-text-warning text-xs">
            This model has no use for a source of this kind — the adapter is kept on the profile, but left behind on every request. What it will accept: {{ hint() }}
            @if (row.repoId) {
              A HuggingFace page only describes the weights; the model wants the file itself, by the download link with /resolve/ in it.
            }
          </p>
        }
        @if (row.standing === 'over-cap') {
          <p class="qt-text-warning text-xs">
            Beyond this model's limit of {{ max() }} — kept on the profile, but left behind on every request until you remove an earlier adapter or return to a model that takes more.
          </p>
        }

        <div>
          <label class="qt-text-label-xs" [attr.for]="'lora-source-' + index">Source</label>
          <div class="flex items-start gap-2">
            <input
              #source
              type="text"
              class="qt-input text-sm"
              [attr.placeholder]="placeholder()"
              [id]="'lora-source-' + index"
              [value]="row.lora.source"
              (input)="change(index, { source: source.value })"
            />
            <button
              type="button"
              class="qt-button shrink-0 px-3 py-2 qt-button-secondary text-xs"
              [disabled]="!row.repoId || row.query?.loading"
              [attr.title]="queryTitle(row.repoId)"
              (click)="query(index, row.lora.source)"
            >
              {{ row.query?.loading ? 'Asking…' : 'Query' }}
            </button>
          </div>
          <p class="qt-text-xs">
            Querying asks HuggingFace what it declares about this adapter — its base model, its weights, its magic word. It settles nothing about whether the two of you will get along.
          </p>
        </div>

        @if (strengthFixed()) {
          <p class="qt-text-xs">
            Strength is not Quilltap's to set for this model: the adapter is applied in whatever measure the model favors.
          </p>
        } @else {
        <div>
          <label class="qt-text-label-xs" [attr.for]="'lora-scale-' + index">Strength — {{ row.scale.toFixed(2) }}</label>
          <input
            #scale
            type="range"
            class="qt-range w-full"
            [id]="'lora-scale-' + index"
            [min]="bounds().min"
            [max]="bounds().max"
            [step]="bounds().step"
            [value]="row.scale"
            (input)="change(index, { scale: +scale.value })"
          />
          <p class="qt-text-xs">
            {{ bounds().min }} to {{ bounds().max }}; this model's own default is {{ bounds().default }}.
          </p>
        </div>
        }

        <div>
          <label class="qt-text-label-xs" [attr.for]="'lora-trigger-' + index">Trigger Phrase (optional)</label>
          <input
            #trigger
            type="text"
            class="qt-input text-sm"
            placeholder="e.g., in the style of ohwx"
            [id]="'lora-trigger-' + index"
            [value]="row.lora.triggerPhrase ?? ''"
            (input)="change(index, { triggerPhrase: trigger.value || undefined })"
          />
          <p class="qt-text-xs">
            Many adapters answer only to a magic word. Whatever you put here is woven into the prompt on every generation that uses this profile.
          </p>
        </div>

        @if (row.query?.result; as result) {
          <qt-lora-query-result
            [result]="result"
            [supportsPrivateWeightsToken]="support().supportsPrivateWeightsToken === true"
            [currentTriggerPhrase]="row.lora.triggerPhrase ?? ''"
            (triggerPhraseUsed)="change(index, { triggerPhrase: $event })"
          />
        }
      </div>
    }

    <div class="flex items-center gap-3">
      <button
        type="button"
        class="qt-button px-3 py-2 qt-button-primary"
        [disabled]="atCap()"
        [attr.title]="atCap() ? 'This model accepts at most ' + max() : 'Attach another adapter'"
        (click)="add()"
      >
        Add LoRA
      </button>
      <span class="qt-text-xs">{{ counted() }} of {{ max() }}</span>
    </div>
  `,
})
export class LoraListEditor {
  /** Resolved support for the selected model. */
  readonly support = input.required<ImageLoraSupport>();
  /** Current value of `parameters.loras`. */
  readonly loras = input.required<ImageLoraSpec[]>();
  /**
   * The profile's `hf_api_token`, when it has one, so gated and private
   * repositories resolve for the people entitled to see them; it rides the
   * request body, never the query string.
   */
  readonly hfToken = input<string>();
  readonly lorasChanged = output<ImageLoraSpec[]>();

  private readonly queries = signal<Record<number, RowQuery | undefined>>({});

  protected readonly bounds = computed(() => resolveLoraScaleBounds(this.support()));
  protected readonly max = computed(() => this.support().maxLoras);
  /** A plugin that declares one value only can send no other. */
  protected readonly strengthFixed = computed(() => this.bounds().min === this.bounds().max);
  /** The rows that take a slot. One of a kind the model does not take has none, so it closes the list to no other. */
  protected readonly counted = computed(() => this.standings().filter((standing) => standing !== 'wrong-source').length);
  protected readonly atCap = computed(() => this.counted() >= this.max());
  protected readonly hint = computed(() => sourceHint(this.support()));
  protected readonly placeholder = computed(() => sourcePlaceholder(this.support()));
  private readonly standings = computed(() => loraStandings(this.loras(), this.support()));
  protected readonly rows = computed(() =>
    this.loras().map((lora, index) => ({
      lora,
      standing: this.standings()[index],
      // The strength the request will carry, which is not always the one stored.
      scale: typeof lora.scale === 'number' ? clampLoraScale(lora.scale, this.support()) : this.bounds().default,
      // The button is offered only when there is a repository to ask about.
      // A weights URL on some other host has no card behind it.
      repoId: extractHuggingFaceRepoId(lora.source),
      query: this.queries()[index],
    })),
  );

  protected queryTitle(repoId: string | null): string {
    return repoId
      ? `Ask HuggingFace about ${repoId}`
      : 'Only a HuggingFace owner/model-name (or a huggingface.co address) can be looked up';
  }

  protected change(index: number, patch: Partial<ImageLoraSpec>): void {
    // An answer about the previous source would be actively misleading beside
    // a new one, so editing the source discards it.
    if (patch.source !== undefined) this.queries.update((queries) => ({ ...queries, [index]: undefined }));
    this.lorasChanged.emit(this.loras().map((lora, i) => (i === index ? { ...lora, ...patch } : lora)));
  }

  protected remove(index: number): void {
    // Rows are keyed by position, so removing one has to shuffle the results
    // down with them, or row 1's findings resurface under row 0.
    this.queries.update((queries) => {
      const next: Record<number, RowQuery | undefined> = {};
      for (const [key, value] of Object.entries(queries)) {
        const at = Number(key);
        if (at !== index) next[at > index ? at - 1 : at] = value;
      }
      return next;
    });
    this.lorasChanged.emit(this.loras().filter((_, i) => i !== index));
  }

  protected add(): void {
    this.lorasChanged.emit([...this.loras(), { source: '', scale: this.bounds().default }]);
  }

  protected async query(index: number, source: string): Promise<void> {
    this.answer(index, { loading: true, result: null });
    const hfToken = this.hfToken();
    try {
      const result = await apiFetch<HuggingFaceLookupResult>('/api/v1/image-profiles?action=lora-metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, ...(hfToken ? { hfToken } : {}) }),
      });
      this.answer(index, { loading: false, result });
    } catch {
      // A failed request is reported in the same panel as a failed lookup:
      // from the reader's chair they are the same disappointment.
      this.answer(index, { loading: false, result: { ok: false, reason: 'network', repoId: null, url: null } });
    }
  }

  private answer(index: number, query: RowQuery): void {
    this.queries.update((queries) => ({ ...queries, [index]: query }));
  }
}
