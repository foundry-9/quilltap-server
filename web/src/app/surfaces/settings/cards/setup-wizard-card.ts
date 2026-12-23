import { ChangeDetectionStrategy, Component } from '@angular/core';

import { Icon } from '../../../ui/icon';

/**
 * The AI Stack Setup Wizard card: a link to the wizard's own tab (lane L25).
 * The port of `SetupWizardCard` (`components/settings/cards/connections-cards.tsx`).
 */
@Component({
  selector: 'qt-setup-wizard-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <a href="/settings/wizard" class="qt-card block p-4 hover:qt-bg-surface-alt transition-colors">
      <div class="flex items-center justify-between gap-4">
        <p class="qt-text-small">Walk through providers, keys, models and profiles in one guided pass.</p>
        <qt-icon name="chevron-right" class="w-5 h-5 qt-text-muted flex-shrink-0" />
      </div>
    </a>
  `,
})
export class SetupWizardCard {}
