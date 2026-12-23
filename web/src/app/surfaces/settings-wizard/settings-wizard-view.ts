import { ChangeDetectionStrategy, Component } from '@angular/core';

import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { injectCloseSelfTab } from '../../workspace/workspace-tab';
import { ProviderWizard } from './provider-wizard';

/**
 * The setup wizard's tab, reached from Settings. The port of
 * `app/settings/wizard/SettingsWizardView.tsx`: finished or cancelled, it
 * brings the Settings tab to the front and closes itself, so a chat streaming
 * in the other pane is untouched.
 */
@Component({
  selector: 'qt-settings-wizard-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderWizard],
  host: { class: 'contents' },
  template: `<qt-provider-wizard mode="settings" (completed)="done()" (cancelled)="done()" />`,
})
export class SettingsWizardView {
  private readonly navigate = injectWorkspaceNavigate();
  private readonly closeSelf = injectCloseSelfTab();

  protected done(): void {
    this.navigate('/settings');
    this.closeSelf();
  }
}
