import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { PageNavigator } from '../page-navigator';
import { QuickSetup } from './quick-setup';

/**
 * First run's Quick Setup page (`/setup/quick`): the one-page alternative to
 * the profile screen and the provider step, reached from the profile screen.
 * The port of `app/setup/quick/page.tsx`.
 */
@Component({
  selector: 'qt-quick-setup-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [QuickSetup],
  template: `<qt-quick-setup [firstRunStep]="3" (completed)="finish()" />`,
})
export class QuickSetupPage {
  private readonly navigator = inject(PageNavigator);

  /** A full page load, so the session and every cache start again after first run. */
  protected finish(): void {
    this.navigator.go('/');
  }
}
