import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody, mount, settle } from '../../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../../testing/query-harness';
import { GroupScenariosCard } from './group-scenarios-card';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GroupScenariosCard],
  template: `<qt-group-scenarios-card groupId="g1" />`,
})
class Host {}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('GroupScenariosCard', () => {
  it('counts the group’s scenarios while closed, and shows the shelf when opened', async () => {
    const { fetchImpl } = routedFetch({
      'GET /api/v1/groups/g1/scenarios': {
        scenarios: [{ path: 'Scenarios/hangar.md', filename: 'hangar', name: 'The Hangar', isDefault: false, archived: false, body: 'Oil.' }],
        warnings: [],
      },
    });
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(createTestQueryClient());
    const { fixture, element } = mount(Host);
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(element.textContent).toContain('Scenarios (1)');
    });
    expect(element.textContent).toContain('Reusable starting scenes offered whenever a member takes a seat');
    expect(element.textContent).not.toContain('The Hangar');
    element.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click();
    await settle(fixture);
    expect(element.querySelector('h4')!.textContent).toBe('The Hangar');
    expect(element.querySelector('input[type="radio"]')!.getAttribute('aria-label')).toBe('Set The Hangar as group default');
    expect(element.textContent).toContain('Ask the Host to set the scene');
  });
});
