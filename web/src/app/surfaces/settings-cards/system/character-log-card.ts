import { ChangeDetectionStrategy, Component } from '@angular/core';

import { queryKeys } from '@/lib/query/keys';
import { CharacterLogSettingsSchema } from '@/lib/schemas/settings.types';

import { InstanceNumberSetting } from '../shared/instance-number-setting';

/**
 * The Log card: how many days the characters' ledger keeps its lines. The nightly
 * housekeeping reads it on its own, whether or not LLM logs are kept; 0 keeps
 * every line. The port of `CharacterLogCard`
 * (`components/settings/cards/context-memory-cards.tsx`).
 */
@Component({
  selector: 'qt-character-log-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InstanceNumberSetting],
  host: { class: 'block' },
  template: `
    <qt-instance-number-setting
      field="retentionDays"
      label="Keep Log lines for"
      unit="days"
      inputId="character-log-retention-days"
      loadingText="Consulting the ledger&hellip;"
      loadFailure="Failed to load the Log's settings"
      saveFailure="Failed to save the Log's settings"
      saved="Log retention saved"
      [url]="url"
      [queryKey]="key"
      [fallback]="fallback"
      [min]="min"
      [max]="max"
    >
      <ng-container intro>
        The Log is the household ledger your characters keep between them &mdash; who owes whom a favour, what was settled at the last council, when the clock in the hall was wound. Left alone it keeps every line in perpetuity, which is generally what one wants of a ledger. Should you prefer the older pages quietly torn out, name the number of days a line may stay, and the nightly housekeeping will see to the rest.
      </ng-container>
      <ng-container footnote>
        Zero keeps every line for good. This dial answers to no one else: the LLM logs keep their own hours on the LLM Logging card, and the Log is tended whether or not those are kept at all.
      </ng-container>
    </qt-instance-number-setting>
  `,
})
export class CharacterLogCard {
  protected readonly url = '/api/v1/settings/character-log';
  protected readonly key = queryKeys.settings.characterLog;
  protected readonly fallback = CharacterLogSettingsSchema.parse({}).retentionDays;
  /** The server's bounds. */
  private readonly dial = CharacterLogSettingsSchema.shape.retentionDays.unwrap();
  protected readonly min = this.dial.minValue ?? 0;
  protected readonly max = this.dial.maxValue ?? undefined;
}
