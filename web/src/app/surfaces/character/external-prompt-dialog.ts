import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { pickProfileId } from '@/lib/profiles/pick';
import type { CharacterScenario, CharacterSystemPrompt } from '@/lib/ui/character/types';

import { injectConnectionProfiles } from '../../data/profiles';
import { Modal, ModalTitle } from '../../ui/modal';
import { characterRequest } from './character-request';

interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  isDefault: boolean;
}

const NO_PROFILES: ProfileRow[] = [];

/**
 * Asks how a prompt for another program is to be written: which model writes
 * it, from which system prompt and scenario, and how long. The port of
 * `ExternalPromptDialog`
 * (`app/aurora/[id]/components/ExternalPromptDialog.tsx`). The server adds the
 * physical description and the wardrobe itself.
 */
@Component({
  selector: 'qt-external-prompt-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <!-- Choices, not typed work: React's dialog does not guard them either. -->
    <qt-modal
      [busy]="generating()"
      [headerless]="true"
      [dirty]="false"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="p-6 flex-1 min-h-0 flex flex-col"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="mb-4 qt-heading-4 flex-shrink-0">Generate External Prompt{{ characterName() ? ' for ' + characterName() : '' }}</qt-modal-title>

      @if (profilesQuery.isLoading()) {
        <div class="qt-loading-state">
          <div class="qt-spinner animate-spin h-6 w-6 rounded-full"></div>
        </div>
      } @else {
        <div class="overflow-y-auto flex-1 pr-2 -mr-2 space-y-4">
          <div>
            <label for="ext-profile" class="mb-2 qt-label">LLM Connection Profile *</label>
            <select #profile id="ext-profile" class="qt-select" (change)="pickedProfileId.set(profile.value)">
              <option value="" [selected]="!profileId()">Select a profile</option>
              @for (one of profiles(); track one.id) {
                <option [value]="one.id" [selected]="one.id === profileId()">{{ one.name }} ({{ one.provider }} / {{ one.modelName }})</option>
              }
            </select>
          </div>

          <div>
            <label for="ext-system-prompt" class="mb-2 qt-label">System Prompt *</label>
            <select #prompt id="ext-system-prompt" class="qt-select" (change)="pickedPromptId.set(prompt.value)">
              <option value="" [selected]="!promptId()">Select a system prompt</option>
              @for (one of systemPrompts(); track one.id) {
                <option [value]="one.id" [selected]="one.id === promptId()">{{ one.name }}{{ one.isDefault ? ' (Default)' : '' }}</option>
              }
            </select>
            @if (systemPrompts().length === 0) {
              <p class="mt-1 text-xs qt-text-destructive">This character has no system prompts. Add one first.</p>
            }
          </div>

          @if (scenarios().length > 0) {
            <div>
              <label for="ext-scenario" class="mb-2 qt-label">Scenario (Optional)</label>
              <select #scenario id="ext-scenario" class="qt-select" (change)="scenarioId.set(scenario.value)">
                <option value="" [selected]="!scenarioId()">None</option>
                @for (one of scenarios(); track one.id) {
                  <option [value]="one.id" [selected]="one.id === scenarioId()">{{ one.title }}</option>
                }
              </select>
            </div>
          }

          <div>
            <label for="ext-max-tokens" class="mb-2 qt-label">Maximum Output Size</label>
            <input
              #size
              id="ext-max-tokens"
              type="range"
              min="1000"
              max="20000"
              step="500"
              class="qt-range w-full"
              [value]="maxTokens()"
              (input)="maxTokens.set(size.valueAsNumber)"
            />
            <div class="mt-1 flex justify-between text-xs qt-text-secondary">
              <span>{{ maxTokens().toLocaleString() }} tokens</span>
              <span>~{{ (maxTokens() * 4).toLocaleString() }} characters</span>
            </div>
          </div>

          @if (error(); as message) {
            <div class="rounded-lg border qt-border-destructive/50 qt-bg-destructive/10 px-3 py-2 text-sm qt-text-destructive">{{ message }}</div>
          }
        </div>
      }

      <div class="mt-4 flex justify-end gap-3 flex-shrink-0">
        <button type="button" class="qt-button qt-button-secondary" [disabled]="generating()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="!canGenerate()" (click)="generate()">
          @if (generating()) {
            <span class="inline-flex items-center gap-2">
              <span class="animate-spin h-4 w-4 qt-border-primary-foreground border-t-transparent rounded-full"></span>
              Generating...
            </span>
          } @else {
            Generate Prompt
          }
        </button>
      </div>
    </qt-modal>
  `,
})
export class ExternalPromptDialog {
  readonly characterId = input.required<string>();
  readonly characterName = input<string>();
  readonly systemPrompts = input<readonly CharacterSystemPrompt[]>([]);
  readonly scenarios = input<readonly CharacterScenario[]>([]);
  readonly closed = output<void>();
  readonly generated = output<string>();

  // A read that fails leaves the list empty.
  protected readonly profilesQuery = injectConnectionProfiles<ProfileRow>();
  protected readonly profiles = computed(() => this.profilesQuery.data() ?? NO_PROFILES);
  protected readonly pickedProfileId = signal('');
  protected readonly profileId = computed(() => this.pickedProfileId() || (pickProfileId(this.profiles(), { lastResort: 'first' }) ?? ''));

  // The default prompt until one is picked. The flag is the answer: the
  // server settles it to its own resolution before the row is sent.
  protected readonly pickedPromptId = signal('');
  protected readonly promptId = computed(
    () => this.pickedPromptId() || (this.systemPrompts().find((one) => one.isDefault)?.id ?? ''),
  );

  protected readonly scenarioId = signal('');
  protected readonly maxTokens = signal(4000);
  protected readonly generating = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canGenerate = computed(() => !!this.profileId() && !!this.promptId() && !this.generating());

  protected async generate(): Promise<void> {
    if (!this.canGenerate()) return;
    this.generating.set(true);
    this.error.set(null);
    try {
      const { prompt } = await characterRequest<{ prompt: string }>(
        `/api/v1/characters/${this.characterId()}?action=generate-external-prompt`,
        {
          method: 'POST',
          body: {
            connectionProfileId: this.profileId(),
            systemPromptId: this.promptId(),
            maxTokens: this.maxTokens(),
            ...(this.scenarioId() && { scenarioId: this.scenarioId() }),
          },
        },
        'Generation failed',
      );
      this.generated.emit(prompt);
    } catch (error) {
      this.error.set(getErrorMessage(error, 'Generation failed'));
    } finally {
      this.generating.set(false);
    }
  }
}
