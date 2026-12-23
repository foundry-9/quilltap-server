import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { ConnectionProfileContextWindowResponse } from '@/lib/api/contract/responses/profiles';
import { MODEL_CAPABILITIES, getModelCapability } from '@/lib/llm/model-capability';
import { MODEL_CLASSES, getModelClass } from '@/lib/llm/model-classes';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { MAX_IMAGES_PER_REQUEST_CEILING, TOOL_RESULT_VERBATIM_TURNS_CEILING } from '@/lib/schemas/profile.types';
import type { ConnectionProfile, ProfileFormData, ProviderRequirements } from '@/lib/ui/profiles/connection-form';

import type { ModelInfo } from '../../../ui/model-selector';
import { NumberText } from '../number-text';
import type { SetField } from './profile-draft';

/**
 * Which context window the saved profile is budgeted against, and where the
 * figure came from (#778). It describes the profile as saved, so it changes
 * when the form is saved, not as it is typed in.
 */
@Component({
  selector: 'qt-context-window-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (query.data(); as window) {
      <p class="qt-text-xs mt-1">{{ window.description }}</p>
    }
  `,
})
export class ContextWindowNote {
  readonly profileId = input.required<string>();
  protected readonly query = injectQuery(() => {
    const id = this.profileId();
    return {
      queryKey: queryKeys.connectionProfiles.contextWindow(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<ConnectionProfileContextWindowResponse>(
          `/api/v1/connection-profiles/${encodeURIComponent(id)}?action=context-window`,
          { signal },
        ),
    };
  });
}

/**
 * Everything an API-backed connection profile has beyond the shared fields and
 * the plugin's own options: the sampling parameters, the tool, vision and
 * web-search switches, the multi-character prefill, the model class and
 * context, the capability and the fallback understudy. The port of `ApiFields`
 * (`components/profiles/ConnectionProfileFields.tsx`).
 */
@Component({
  selector: 'qt-connection-profile-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContextWindowNote, NumberText],
  host: { class: 'block space-y-4' },
  template: `
    @let form = draft();
    @let needs = requirements();

    <!-- Model Parameters -->
    <div class="border-t qt-border-default pt-4">
      <h4 class="font-medium text-sm mb-3">Model Parameters (Optional)</h4>
      @if (!needs.supportsSamplingParameters) {
        <p class="qt-text-xs mb-3">
          This provider chooses its own temperature and Top P; only the token ceiling is yours to set.
        </p>
      }
      <div class="grid gap-4" [class]="needs.supportsSamplingParameters ? 'grid-cols-3' : 'grid-cols-1'">
        @if (needs.supportsSamplingParameters) {
          <div>
            <label for="temperature" class="block qt-text-label mb-2">
              Temperature ({{ form.temperature ?? 'provider default' }})
            </label>
            <input
              #temperature
              type="range"
              id="temperature"
              min="0"
              max="2"
              step="0.1"
              class="qt-range w-full"
              [value]="form.temperature ?? 1"
              (input)="setField()('temperature', +temperature.value)"
            />
            <p class="qt-text-xs mt-1">0 = deterministic, 2 = creative</p>
            @if (form.temperature !== null) {
              <button type="button" class="qt-button-ghost qt-text-xs mt-1" (click)="setField()('temperature', null)">
                Use provider default
              </button>
            }
          </div>
        }

        <div>
          <label for="maxTokens" class="block qt-text-label mb-2">Max Tokens</label>
          <input
            #maxTokens
            type="number"
            id="maxTokens"
            class="qt-input"
            placeholder="Provider default"
            min="1"
            [max]="maxTokensLimit()"
            [qtNumberText]="form.maxTokens"
            (input)="setMaxTokens(maxTokens.value)"
          />
          <p class="qt-text-xs mt-1">{{ maxTokensNote() }}</p>
        </div>

        @if (needs.supportsSamplingParameters) {
          <div>
            <label for="topP" class="block qt-text-label mb-2">Top P ({{ form.topP ?? 'provider default' }})</label>
            <input
              #topP
              type="range"
              id="topP"
              min="0"
              max="1"
              step="0.05"
              class="qt-range w-full"
              [value]="form.topP ?? 1"
              (input)="setField()('topP', +topP.value)"
            />
            <p class="qt-text-xs mt-1">Nucleus sampling (0-1)</p>
            @if (form.topP !== null) {
              <button type="button" class="qt-button-ghost qt-text-xs mt-1" (click)="setField()('topP', null)">
                Use provider default
              </button>
            }
          </div>
        }
      </div>
    </div>

    <!-- Checkboxes (the default box is the shell's) -->
    <div class="space-y-2 pt-2">
      <div class="flex items-center gap-2">
        <input #cheap type="checkbox" id="isCheap" class="qt-checkbox" [checked]="form.isCheap" (change)="setField()('isCheap', cheap.checked)" />
        <label for="isCheap" class="text-sm">Mark as cheap LLM (for cost-effective tasks)</label>
      </div>
      <div class="flex items-center gap-2">
        <input
          #dangerous
          type="checkbox"
          id="isDangerousCompatible"
          class="qt-checkbox"
          [checked]="form.isDangerousCompatible"
          (change)="setField()('isDangerousCompatible', dangerous.checked)"
        />
        <label for="isDangerousCompatible" class="text-sm">
          Uncensored-compatible (suitable for dangerous/sensitive content routing)
        </label>
      </div>
      <div class="flex items-center gap-2">
        <input
          #tools
          type="checkbox"
          id="allowToolUse"
          class="qt-checkbox"
          [checked]="form.allowToolUse"
          (change)="setField()('allowToolUse', tools.checked)"
        />
        <label for="allowToolUse" class="text-sm">
          Allow tool use (overrides chat and project tool settings when disabled)
        </label>
      </div>
      @if (!needs.supportsToolUse) {
        <p class="qt-text-xs ml-6">
          This provider does not advertise tool support, so new profiles start with it off. If your endpoint does speak native function calling — llama-server with <code> --jinja</code>, vLLM, LM Studio — you may turn it on regardless.
        </p>
      }
      @if (form.allowToolUse) {
        <div class="flex flex-col gap-1 ml-6">
          <label for="pseudoToolMode" class="text-sm">Tool format</label>
          <select
            #toolMode
            id="pseudoToolMode"
            class="qt-select w-full max-w-md"
            title="How tool calls are framed on the wire. Auto picks the right format for the model; simple-json is the new pseudo-tool surface for models without native function calling; text-block is the legacy format kept for compatibility."
            (change)="setToolMode(toolMode.value)"
          >
            @for (mode of toolModes; track mode.value) {
              <option [value]="mode.value" [selected]="mode.value === form.pseudoToolMode">{{ mode.label }}</option>
            }
          </select>
          <p class="qt-text-xs mt-1">
            Auto: native for capable models, otherwise simple JSON. Override only if your model needs a particular dialect.
          </p>
          <label for="toolResultVerbatimTurns" class="qt-text-label mt-3">Keep tool results in full for (turns)</label>
          <input
            #verbatim
            type="number"
            id="toolResultVerbatimTurns"
            name="toolResultVerbatimTurns"
            min="0"
            step="1"
            class="qt-input w-full max-w-xs"
            aria-describedby="toolResultVerbatimTurns-hint"
            [max]="verbatimTurnsCeiling"
            [qtNumberText]="form.toolResultVerbatimTurns"
            (input)="setField()('toolResultVerbatimTurns', verbatim.value)"
          />
          <p id="toolResultVerbatimTurns-hint" class="qt-text-xs mt-1">
            After this many turns, an old search or reading is folded down to a one-line note and the model must ask again to see it. Fewer turns keep the conversation lean; but each fold rewrites the history behind it, which spoils a prompt cache from that point. Set 0 to keep every result in full — kindest to a cached model.
          </p>
        </div>
      }
      <div class="flex flex-col gap-1">
        <div class="flex items-center gap-2">
          <input
            #prefill
            type="checkbox"
            id="multiCharacterPrefill"
            class="qt-checkbox"
            [checked]="form.multiCharacterPrefill"
            (change)="setField()('multiCharacterPrefill', prefill.checked)"
          />
          <label for="multiCharacterPrefill" class="text-sm">
            Announce the speaker in multi-character scenes ([Name] prefill)
          </label>
        </div>
        <p class="qt-text-xs ml-6">
          Ticked, a multi-character turn is handed to the model already opened with <code>[Name]</code>, so it can only continue that character's line. Unticked, the same instruction is given in prose and the model is left to begin the turn itself — the default, and quite enough for any modern model. Tick it only for a weaker model that insists on speaking for the whole company; never for one that refuses an opened turn, swallows its reasoning behind one, or answers it with gibberish.
        </p>
        @if (form.multiCharacterPrefill && modelRefusesPrefill()) {
          <p class="qt-text-xs qt-text-warning ml-6">
            Recent Claude models — whether reached through Anthropic or by way of a go-between such as OpenRouter — reject a request handed over mid-turn and will return an error on every multi-character reply. Leave this unticked unless you know your model tolerates it.
          </p>
        }
        @if (form.multiCharacterPrefill && !modelRefusesPrefill() && runsThinkingTurn()) {
          <p class="qt-text-xs qt-text-warning ml-6">
            This model reasons before it answers, and a turn handed over already opened sits badly with that: some providers refuse the request outright, others quietly swallow the reasoning altogether. A model that deliberates over whose turn it is rarely needs the name put in its mouth — leave this unticked unless you have watched yours cope.
          </p>
        }
      </div>
      <div class="flex items-center gap-2">
        <input
          #vision
          type="checkbox"
          id="supportsImageUpload"
          class="qt-checkbox"
          [checked]="form.supportsImageUpload"
          (change)="setField()('supportsImageUpload', vision.checked)"
        />
        <label for="supportsImageUpload" class="text-sm">Supports image attachments (vision input)</label>
      </div>
      @if (form.supportsImageUpload) {
        <div class="ml-6">
          <label for="maxImagesPerRequest" class="block qt-text-label mb-2">Most images per request</label>
          <input
            #mostImages
            type="number"
            id="maxImagesPerRequest"
            name="maxImagesPerRequest"
            min="1"
            step="1"
            class="qt-input"
            aria-describedby="maxImagesPerRequest-hint"
            [max]="imagesCeiling"
            [qtNumberText]="form.maxImagesPerRequest"
            (input)="setField()('maxImagesPerRequest', mostImages.value)"
          />
          <p id="maxImagesPerRequest-hint" class="qt-text-xs mt-1">
            Some models refuse a request with more than a handful of pictures. When a turn gathers more than this, the newest are sent and the rest are described in words.
          </p>
        </div>
      }
      <div class="flex items-center gap-2">
        <input
          #webSearch
          type="checkbox"
          id="allowWebSearch"
          class="qt-checkbox"
          [checked]="form.allowWebSearch"
          (change)="setField()('allowWebSearch', webSearch.checked)"
        />
        <label for="allowWebSearch" class="text-sm">Allow web search tool</label>
      </div>
      @if (needs.supportsWebSearch) {
        <div class="flex items-center gap-2">
          <input
            #nativeSearch
            type="checkbox"
            id="useNativeWebSearch"
            class="qt-checkbox"
            [checked]="form.useNativeWebSearch"
            (change)="setField()('useNativeWebSearch', nativeSearch.checked)"
          />
          <label for="useNativeWebSearch" class="text-sm">Use provider native web search</label>
        </div>
      }
    </div>

    <!-- Model Class and Max Context -->
    <div class="grid grid-cols-2 gap-4">
      <div>
        <label for="modelClass" class="block qt-text-label mb-2">Model Class</label>
        <select #modelClass id="modelClass" name="modelClass" class="qt-select" (change)="setModelClass(modelClass.value)">
          <option value="" [selected]="!form.modelClass">(None)</option>
          @for (one of modelClasses; track one.name) {
            <option [value]="one.name" [selected]="one.name === form.modelClass">{{ one.name }} (Tier {{ one.tier }})</option>
          }
        </select>
        @if (classNote(); as note) {
          <p class="qt-text-xs mt-1">{{ note }}</p>
        }
        <p class="qt-text-xs mt-1">
          A class is the measure of a model's hat — how much it can hold at once — and says nothing of the head beneath it.
        </p>
      </div>
      <div>
        <label for="maxContext" class="block qt-text-label mb-2">Max Context (tokens)</label>
        <input
          #maxContext
          type="number"
          id="maxContext"
          name="maxContext"
          class="qt-input"
          placeholder="e.g., 128000"
          min="1"
          [qtNumberText]="form.maxContext"
          (input)="setField()('maxContext', maxContext.value)"
        />
        <p class="qt-text-xs mt-1">Override context window size. Leave blank to use provider default.</p>
        @if (profileId(); as id) {
          <qt-context-window-note [profileId]="id" />
        }
      </div>
    </div>

    <!-- Capability: how strong the model is, as distinct from how large. -->
    <div>
      <label for="capability" class="block qt-text-label mb-2">Capability</label>
      <select #capability id="capability" name="capability" class="qt-select" (change)="setCapability(capability.value)">
        <option value="" [selected]="!form.capability">(Not stated)</option>
        @for (level of capabilities; track level.name) {
          <option [value]="level.name" [selected]="level.name === form.capability">{{ level.label }}</option>
        }
      </select>
      <p class="qt-text-xs mt-1">{{ capabilityNote() }}</p>
    </div>

    <!-- Fallback, the understudies. API transport only: a Courier request is
         carried by hand, so nothing about it can stand in automatically. It sits
         by Capability and Model Class because the stand-in below is only as good
         as those fields. -->
    <div class="qt-card p-4 space-y-3">
      <div>
        <h4 class="qt-text-label">Fallback</h4>
        <p class="qt-text-xs mt-1">
          Should this connection be indisposed — a refused key, a rate limit, a provider gone dark — the show need not come down. Name an understudy and the call is passed along without a word to anyone.
        </p>
      </div>

      <div>
        <label for="fallbackProfileId" class="block qt-text-label mb-2">Understudy</label>
        <select
          #understudy
          id="fallbackProfileId"
          name="fallbackProfileId"
          class="qt-select"
          (change)="setField()('fallbackProfileId', understudy.value)"
        >
          <option value="" [selected]="!form.fallbackProfileId">(None — the call simply fails)</option>
          @for (candidate of understudies(); track candidate.id) {
            <option [value]="candidate.id" [selected]="candidate.id === form.fallbackProfileId">
              {{ candidate.name }} — {{ candidate.provider }} {{ candidate.modelName }}
            </option>
          }
        </select>
        @if (keylessUnderstudy(); as name) {
          <p class="qt-text-xs qt-text-warning mt-1">
            {{ name }} has no API key attached yet. The understudy will be skipped until one arrives.
          </p>
        }
      </div>

      <div class="flex items-center gap-2">
        <input
          #tier
          type="checkbox"
          id="allowTierFallback"
          name="allowTierFallback"
          class="qt-checkbox"
          [checked]="form.allowTierFallback"
          (change)="setField()('allowTierFallback', tier.checked)"
        />
        <label for="allowTierFallback" class="text-sm">
          Draft a stand-in from the company when both named players are indisposed
        </label>
      </div>
      <p class="qt-text-xs">
        One further attempt, and one only: a connection at least as capable, preferring a different provider than the one that just failed. A connection marked cheap is never sent on for one that is not.
        @if (!form.capability) {
          <ng-container>State a Capability above and the choice will be a great deal better informed — without one, the understudy is judged by the size of its Model Class alone{{ form.modelClass ? '' : ', and with neither, only your other unclassified connections are eligible' }}.</ng-container>
        }
      </p>
    </div>
  `,
})
export class ConnectionProfileFields {
  /** The saved profile being edited; absent while a new one is being made. */
  readonly profileId = input<string>();
  readonly draft = input.required<ProfileFormData>();
  readonly setField = input.required<SetField<ProfileFormData>>();
  readonly requirements = input.required<ProviderRequirements>();
  /** The selected model's facts, when a fetched list describes it. */
  readonly modelInfo = input.required<ModelInfo | null>();
  /** The model refuses an opened turn (Anthropic, or Claude anywhere). */
  readonly modelRefusesPrefill = input.required<boolean>();
  /** The model reasons before it answers (the plugin's thinking rule). */
  readonly runsThinkingTurn = input.required<boolean>();
  /** Profiles that may stand in for this one (not itself, not a Courier). */
  readonly understudies = input.required<readonly ConnectionProfile[]>();
  /** The chosen understudy's name, when it wants a key and has none. */
  readonly keylessUnderstudy = input.required<string | null>();

  protected readonly modelClasses = MODEL_CLASSES;
  protected readonly capabilities = MODEL_CAPABILITIES;
  protected readonly verbatimTurnsCeiling = TOOL_RESULT_VERBATIM_TURNS_CEILING;
  protected readonly imagesCeiling = MAX_IMAGES_PER_REQUEST_CEILING;
  protected readonly toolModes: readonly { value: ProfileFormData['pseudoToolMode']; label: string }[] = [
    { value: 'auto', label: 'Auto (recommended)' },
    { value: 'native', label: 'Native function calling' },
    { value: 'simple-json', label: 'Simple JSON (<tool_call>…)' },
    { value: 'text-block', label: 'Text-block ([[TOOL ...]]) — legacy' },
  ];

  /** The highest Max Tokens the selected model reports (128,000 when unknown). */
  protected readonly maxTokensLimit = computed(() => this.modelInfo()?.maxOutputTokens || 128000);
  protected readonly maxTokensNote = computed(() => {
    const reported = this.modelInfo()?.maxOutputTokens;
    return reported ? `Reported model limit: ${reported.toLocaleString()}` : 'Max output tokens';
  });

  protected readonly classNote = computed(() => {
    const { modelClass, modelClassSource } = this.draft();
    const found = modelClass ? getModelClass(modelClass) : null;
    if (!found) return null;
    const source =
      modelClassSource === 'derived'
        ? ' | Measured from the limits by Auto-Configure'
        : modelClassSource === 'chosen'
          ? ' | Chosen by hand'
          : '';
    return `Context: ${found.maxContext.toLocaleString()} | Output: ${found.maxOutput.toLocaleString()} | Tags: ${found.tags.join(', ')}${source}`;
  });

  protected readonly capabilityNote = computed(() => {
    const level = getModelCapability(this.draft().capability);
    return level
      ? `${level.label}: ${level.description}.`
      : 'How formidable a mind this connection engages: a light and nimble errand-runner, a dependable workhorse, or the maker\u2019s flagship. Auto-Configure will venture an opinion; yours outranks it.';
  });

  protected setMaxTokens(typed: string): void {
    const parsed = parseInt(typed, 10);
    // Emptied means unset: the provider's own ceiling applies (#256).
    this.setField()('maxTokens', Number.isFinite(parsed) ? parsed : null);
  }

  protected setToolMode(mode: string): void {
    this.setField()('pseudoToolMode', mode as ProfileFormData['pseudoToolMode']);
  }

  protected setModelClass(name: string): void {
    // A class picked here is the operator's own, whatever set the last one.
    this.setField()('modelClass', name);
    this.setField()('modelClassSource', name ? 'chosen' : '');
  }

  protected setCapability(level: string): void {
    this.setField()('capability', level as ProfileFormData['capability']);
  }
}
