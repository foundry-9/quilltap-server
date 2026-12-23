import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { ProviderWizard } from '../../surfaces/settings-wizard/provider-wizard';
import { PageNavigator } from '../page-navigator';

/**
 * Step 3 of first run (`/setup/providers`): the provider setup wizard, the
 * same one Settings opens, starting from nothing. The port of
 * `app/setup/providers/page.tsx`.
 */
@Component({
  selector: 'qt-provider-setup-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderWizard],
  template: `<qt-provider-wizard mode="setup" [firstRunStep]="3" (completed)="finish()" />`,
})
export class ProviderSetupPage {
  private readonly navigator = inject(PageNavigator);

  /** A full page load, so the session and every cache start again after first run. */
  protected finish(): void {
    this.navigator.go('/');
  }
}
