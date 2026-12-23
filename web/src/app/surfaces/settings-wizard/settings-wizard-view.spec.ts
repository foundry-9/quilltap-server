import { provideRouter } from '@angular/router';

import { clearBody } from '../../testing/dom';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { EMPTY_CONFIG, mountWizard } from './spec-kit';
import { SettingsWizardView } from './settings-wizard-view';

describe('SettingsWizardView', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('when left, brings Settings to the front and closes its own tab', async () => {
    const workspace = { openTab: vi.fn(), closeTab: vi.fn() };
    const { press, says } = mountWizard(SettingsWizardView, {
      routes: EMPTY_CONFIG,
      providers: [
        provideRouter([]) as never,
        { provide: WorkspaceService, useValue: workspace },
        { provide: WorkspaceTabRef, useValue: { id: 'tab-wizard' } },
      ],
    });
    await says('Widgetworks');
    await press('Back');
    expect(workspace.openTab.mock.calls[0][0]).toBe('settings');
    expect(workspace.closeTab).toHaveBeenCalledWith('tab-wizard');
  });
});
