import { ChangeDetectionStrategy, Component } from '@angular/core';

import { queryKeys } from '@/lib/query/keys';
import { DataRetentionSettingsSchema } from '@/lib/schemas/settings.types';

import { InstanceNumberSetting } from '../shared/instance-number-setting';

/**
 * The Data Retention card: how long a quiet chat keeps its working data, which
 * the nightly maintenance reads. Instance-wide; a chat has no dial of its own.
 * The port of `DataRetentionSettings`.
 */
@Component({
  selector: 'qt-data-retention-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InstanceNumberSetting],
  host: { class: 'block' },
  template: `
    <qt-instance-number-setting
      field="staleChatDays"
      label="Keep inactive chats&rsquo; working data for"
      unit="days"
      inputId="stale-chat-days"
      loadingText="Loading retention settings&hellip;"
      loadFailure="Failed to load data-retention settings"
      saveFailure="Failed to save data-retention settings"
      saved="Retention window saved"
      [url]="url"
      [queryKey]="key"
      [fallback]="fallback"
      [min]="min"
      [max]="max"
    >
      <ng-container intro>
        A conversation left to gather dust accumulates a surprising amount of behind-the-scenes paraphernalia — compression caches, pre-rendered pages, the models&rsquo; own scratch-work. Once a chat has gone this many days without anyone actually speaking in it, Quilltap&rsquo;s nightly housekeeping quietly tidies that working data away. The conversation itself — every word anyone said — remains exactly as you left it, and the tidied bits are rebuilt the moment you take up the thread again.
      </ng-container>
      <ng-container footnote>
        Applies to the whole establishment — there is no per-chat dial. Announcements from the Staff don&rsquo;t count as activity; only you and your characters do.
      </ng-container>
    </qt-instance-number-setting>
  `,
})
export class DataRetentionCard {
  protected readonly url = '/api/v1/settings/data-retention';
  protected readonly key = queryKeys.settings.dataRetention;
  protected readonly fallback = DataRetentionSettingsSchema.parse({}).staleChatDays;
  /** The server's bounds. */
  private readonly dial = DataRetentionSettingsSchema.shape.staleChatDays.unwrap();
  protected readonly min = this.dial.minValue ?? 1;
  protected readonly max = this.dial.maxValue ?? undefined;
}
