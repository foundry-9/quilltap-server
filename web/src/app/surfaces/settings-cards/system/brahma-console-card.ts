import { ChangeDetectionStrategy, Component } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { queryKeys } from '@/lib/query/keys';
import { DEFAULT_BRAHMA_MAX_AGENT_TURNS } from '@/lib/schemas/settings.types';

import { InlineBrahmaProfileSelect } from '../../../ui/inline-brahma-profile-select';
import { InstanceNumberSetting } from '../shared/instance-number-setting';
import { injectInstanceSetting } from '../shared/instance-setting';

/**
 * The Brahma Console card: how many turns the Console may take on a question, and
 * which engine answers `@Brahma` in the Salon. Each control sends its own field
 * only; the server keeps the other. The port of `BrahmaConsoleSettings`.
 */
@Component({
  selector: 'qt-brahma-console-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InlineBrahmaProfileSelect, InstanceNumberSetting],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <qt-instance-number-setting
        field="maxAgentTurns"
        label="Let the Console take up to"
        unit="turns"
        inputId="brahma-max-turns"
        loadingText="Loading Console settings&hellip;"
        loadFailure="Failed to load Brahma Console settings"
        saveFailure="Failed to save Brahma Console settings"
        saved="Console turn budget saved"
        [url]="url"
        [queryKey]="key"
        [fallback]="fallback"
        [min]="1"
      >
        <ng-container intro>
          Put a knotty question to the Brahma Console &mdash; &ldquo;where in the ledgers is such-and-such buried?&rdquo; &mdash; and it sets about the search one step at a time: a query here, a document read there, each a <em>turn</em> at the telegraph key. This dial sets how many turns it may take on a single question before it must down tools and tell you what it has found so far. Raise it when the Console keeps running out of rope mid-investigation; the higher ceiling costs nothing on questions it answers quickly.
        </ng-container>
        <ng-container footnote>
          A generous budget only helps a Console that is making headway. Should it fall to asking the same question twice over, Quilltap notices the engine chasing its own tail and calls a halt regardless of this figure &mdash; so raising the ceiling never lets a truly stuck search run on and on.
        </ng-container>
      </qt-instance-number-setting>
      @if (!engine.isLoading()) {
        <div class="space-y-2">
          <label for="brahma-inline-profile" class="qt-text-label block">
            Engine for <code>&#64;Brahma</code> in the Salon
          </label>
          <p class="qt-text-small qt-text-muted">
            Summon Brahma mid-conversation with <code>&#64;Brahma:</code> or <code>&#64;Brahma?</code> and he consults the ledgers on whichever engine is named here. A project may name an engine of its own on its Prospero page, which takes precedence within that project&rsquo;s chats; should the chosen profile be dismissed from service, Brahma quietly falls back on your default.
          </p>
          <qt-inline-brahma-profile-select
            selectId="brahma-inline-profile"
            inheritLabel="Use my default profile"
            [value]="engine.data()?.inlineConnectionProfileId"
            [disabled]="engine.saving()"
            (chosen)="engine.save({ inlineConnectionProfileId: $event })"
          />
        </div>
      }
    </div>
  `,
})
export class BrahmaConsoleCard {
  protected readonly url = '/api/v1/settings/brahma-console';
  protected readonly key = queryKeys.settings.brahmaConsole;
  protected readonly fallback = DEFAULT_BRAHMA_MAX_AGENT_TURNS;
  protected readonly engine = injectInstanceSetting<{ inlineConnectionProfileId?: string | null }>({
    queryKey: queryKeys.settings.brahmaConsole,
    url: this.url,
    saved: 'Inline Brahma engine saved',
    failed: (error) => getErrorMessage(error, 'Failed to save Brahma Console settings'),
  });
}
