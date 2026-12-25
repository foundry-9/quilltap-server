import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { PageNavigator } from '../page-navigator';
import { QuickSetup } from './quick-setup';
import { QuickSetupPage } from './quick-setup-page';
import { By } from '@angular/platform-browser';

describe('QuickSetupPage', () => {
  const go = vi.fn();

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    go.mockReset();
  });

  it('draws Quick Setup as step 3 of 3 and loads the home page when it completes', async () => {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/v1/providers': { providers: [] },
        'GET /api/v1/characters?controlledBy=user&limit=1': { characters: [] },
        'GET /api/v1/api-keys': { apiKeys: [] },
      }).fetchImpl,
    );
    configureQueryTestBed(createTestQueryClient());
    const { fixture, element } = mount(QuickSetupPage, [
      { provide: PageNavigator, useValue: { path: '/setup/quick', go, reload: vi.fn() } },
    ]);

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain('Step 3 of 3');
    });
    expect(element.querySelector('h1')?.textContent).toBe('The Express Route');

    const quickSetup = fixture.debugElement.query(By.directive(QuickSetup)).componentInstance as QuickSetup;
    quickSetup.completed.emit();
    await settle(fixture);

    expect(go).toHaveBeenCalledWith('/');
  });
});
