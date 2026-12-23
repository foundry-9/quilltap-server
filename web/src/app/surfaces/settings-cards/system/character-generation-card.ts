import { ChangeDetectionStrategy, Component } from '@angular/core';

import { queryKeys } from '@/lib/query/keys';
import { CharacterGenerationSettingsSchema } from '@/lib/schemas/settings.types';

import { InstanceNumberSetting } from '../shared/instance-number-setting';

/**
 * The Character Generation card: how many model calls the character generators
 * make at once. The port of `CharacterGenerationSettings`.
 */
@Component({
  selector: 'qt-character-generation-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InstanceNumberSetting],
  host: { class: 'block' },
  template: `
    <qt-instance-number-setting
      field="maxParallelCalls"
      label="Send the model at most"
      unit="calls at a time"
      inputId="character-generation-parallel-calls"
      loadingText="Loading character-generation settings&hellip;"
      loadFailure="Failed to load character-generation settings"
      saveFailure="Failed to save character-generation settings"
      saved="Parallel calls saved"
      [url]="url"
      [queryKey]="key"
      [fallback]="fallback"
      [min]="min"
      [max]="max"
    >
      <ng-container intro>
        When Aurora sets the AI Wizard to drafting a character, refines one from memories and instructions, or summons one from lore, the work is a long queue of separate errands to the model — one for each field, each scenario, each system prompt, the wardrobe, and so forth. None of them waits upon another&rsquo;s answer, so several may be dispatched at once and the whole affair concluded a good deal sooner. This dial sets how many are abroad at any one moment.
      </ng-container>
      <ng-container footnote>
        <strong>A word of caution:</strong> raising this does no good against many local models. A model running on your own machine (Ollama, LM Studio and their kin) generally attends to one request at a time, so extra calls merely wait in its queue — or slow one another down. A hosted provider with strict rate limits may also refuse a crowd; if a run begins losing passes to errors, turn this down. Set it to 1 to have the calls made strictly one after another.
      </ng-container>
    </qt-instance-number-setting>
  `,
})
export class CharacterGenerationCard {
  protected readonly url = '/api/v1/settings/character-generation';
  protected readonly key = queryKeys.settings.characterGeneration;
  protected readonly fallback = CharacterGenerationSettingsSchema.parse({}).maxParallelCalls;
  /** The server's bounds. */
  private readonly dial = CharacterGenerationSettingsSchema.shape.maxParallelCalls.unwrap();
  protected readonly min = this.dial.minValue ?? 1;
  protected readonly max = this.dial.maxValue ?? undefined;
}
