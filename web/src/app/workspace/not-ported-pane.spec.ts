import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { WorkspaceTab } from '@/lib/workspace/types';

import { clearBody, mount, settle } from '../testing/dom';
import { NotPortedPane } from './not-ported-pane';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NotPortedPane],
  template: `<qt-not-ported-pane [tab]="tab()" />`,
})
class Host {
  readonly tab = signal<WorkspaceTab>({ id: 't-1', kind: 'scenarios', title: 'Scenarios' });
}

const pane = () => document.querySelector<HTMLElement>('[data-testid="not-ported-pane"]') as HTMLElement;

describe('qt-not-ported-pane', () => {
  afterEach(() => {
    clearBody();
  });

  it('shows the tab’s title as the page heading', async () => {
    await settle(mount(Host).fixture);
    const heading = pane().querySelector('h1');
    expect(heading?.textContent).toBe('Scenarios');
    expect(heading?.classList.contains('qt-heading-1')).toBe(true);
    expect(pane().classList.contains('qt-page-container')).toBe(true);
  });

  it('names the tab kind and says it is not ported', async () => {
    await settle(mount(Host).fixture);
    expect(pane().getAttribute('data-not-ported')).toBe('scenarios');
    expect(pane().querySelector('p')?.textContent).toBe(
      'This surface (tab kind "scenarios") has not been ported to the Angular app yet.',
    );
  });

  it('follows the tab it is given', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    fixture.componentInstance.tab.set({ id: 't-2', kind: 'photos', title: 'The Darkroom Shelf' });
    await settle(fixture);
    expect(pane().querySelector('h1')?.textContent).toBe('The Darkroom Shelf');
    expect(pane().getAttribute('data-not-ported')).toBe('photos');
    expect(pane().querySelector('p')?.textContent).toContain('tab kind "photos"');
  });
});
