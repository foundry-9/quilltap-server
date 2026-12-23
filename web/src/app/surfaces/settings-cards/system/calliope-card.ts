import { ChangeDetectionStrategy, Component } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { queryKeys } from '@/lib/query/keys';
import { DEFAULT_CALLIOPE_MAX_AGENT_TURNS } from '@/lib/schemas/settings.types';

import { InlineBrahmaProfileSelect } from '../../../ui/inline-brahma-profile-select';
import { InstanceNumberSetting } from '../shared/instance-number-setting';
import { injectInstanceSetting } from '../shared/instance-setting';

/**
 * Calliope's card: the engine her conversations fall back to, and her turn
 * budget. Each control sends its own field only. The port of `CalliopeSettings`
 * (`components/settings/calliope/`).
 */
@Component({
  selector: 'qt-calliope-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InlineBrahmaProfileSelect, InstanceNumberSetting],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      @if (!engine.isLoading()) {
        <div class="space-y-2">
          <label for="calliope-engine" class="qt-text-label block">Calliope&rsquo;s engine</label>
          <p class="qt-text-small qt-text-muted">
            The muse attends the theme editor on whichever engine is named here, unless a conversation has been switched to another in her panel. She reads and proposes through her own tools, so only profiles that permit tool use are offered; should hers be dismissed from service, or forbidden its tools, she falls back on your default.
          </p>
          <qt-inline-brahma-profile-select
            selectId="calliope-engine"
            inheritLabel="Use my default profile"
            [value]="engine.data()?.connectionProfileId"
            [disabled]="engine.saving()"
            (chosen)="engine.save({ connectionProfileId: $event })"
          />
        </div>
      }
      <qt-instance-number-setting
        field="maxAgentTurns"
        label="Let Calliope take up to"
        unit="turns"
        inputId="calliope-max-turns"
        loadingText="Consulting the muse&hellip;"
        loadFailure="Failed to load Calliope's settings"
        saveFailure="Failed to save Calliope's settings"
        saved="Calliope's turn budget saved"
        [url]="url"
        [queryKey]="key"
        [fallback]="fallback"
        [min]="1"
      >
        <ng-container intro>
          Ask Calliope for a new look and she works it out a step at a time &mdash; reading the draft, looking up a token, measuring a contrast, setting down a proposal &mdash; each a <em>turn</em>. This dial sets how many she may take on one request before she must stop and say where she got to.
        </ng-container>
        <ng-container footnote>
          Should she fall to asking the same question twice over, Quilltap calls a halt regardless of this figure, so a higher ceiling never lets a muse run in circles.
        </ng-container>
      </qt-instance-number-setting>
    </div>
  `,
})
export class CalliopeCard {
  protected readonly url = '/api/v1/settings/calliope';
  protected readonly key = queryKeys.settings.calliope;
  protected readonly fallback = DEFAULT_CALLIOPE_MAX_AGENT_TURNS;
  protected readonly engine = injectInstanceSetting<{ connectionProfileId?: string | null }>({
    queryKey: queryKeys.settings.calliope,
    url: this.url,
    saved: 'Calliope’s engine saved',
    failed: (error) => getErrorMessage(error, 'Failed to save Calliope’s settings'),
  });
}
