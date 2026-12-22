import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { EntityTabs, type EntityTab } from './entity-tabs';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EntityTabs],
  template: `
    <qt-entity-tabs [tabs]="tabs()" [activeTab]="active()" [contentClass]="contentClass()" (tabChange)="changes.push($event)">
      <ng-template let-shown>
        <p data-testid="content">Showing {{ shown }}</p>
      </ng-template>
    </qt-entity-tabs>
  `,
})
class Host {
  readonly tabs = signal<readonly EntityTab[]>([
    { id: 'details', label: 'Details', icon: 'profile' },
    { id: 'memories', label: 'Memories' },
    { id: 'wardrobe', label: 'Wardrobe', icon: 'wardrobe' },
  ]);
  readonly active = signal('details');
  readonly contentClass = signal('');
  readonly changes: string[] = [];
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EntityTabs],
  template: `<qt-entity-tabs [tabs]="tabs" activeTab="only" ariaLabel="Project sections" />`,
})
class Bare {
  readonly tabs: readonly EntityTab[] = [{ id: 'only', label: 'Only' }];
}

const nav = () => document.querySelector<HTMLElement>('nav') as HTMLElement;
const buttons = () => [...nav().querySelectorAll<HTMLButtonElement>('button')];
const content = () => document.querySelector<HTMLElement>('[data-testid="content"]');

describe('qt-entity-tabs', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;

  beforeEach(async () => {
    fixture = mount(Host).fixture;
    host = fixture.componentInstance;
    await settle(fixture);
  });

  afterEach(() => {
    clearBody();
  });

  it('draws one button per tab, in order, in a named strip', () => {
    expect(nav().classList.contains('qt-tab-group')).toBe(true);
    expect(nav().getAttribute('aria-label')).toBe('Tabs');
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(['Details', 'Memories', 'Wardrobe']);
    expect(buttons().every((button) => button.type === 'button' && button.classList.contains('qt-tab'))).toBe(true);
    expect(document.querySelector('.qt-tab-divider')).not.toBeNull();
  });

  it('marks the active tab, for the eye and for assistive technology', () => {
    expect(buttons().map((button) => button.classList.contains('qt-tab-active'))).toEqual([true, false, false]);
    expect(buttons().map((button) => button.getAttribute('aria-current'))).toEqual(['page', null, null]);
  });

  it('keeps the icon’s place for every tab and fills it only where an icon is named', () => {
    const slots = buttons().map((button) => button.querySelector('.qt-tab-icon'));
    expect(slots.every(Boolean)).toBe(true);
    expect(slots.map((slot) => slot?.querySelector('qt-icon') !== null)).toEqual([true, false, true]);
  });

  it('reports a click and leaves the active tab to its owner', async () => {
    buttons()[1]?.click();
    await settle(fixture);
    expect(host.changes).toEqual(['memories']);
    expect(buttons()[0]?.getAttribute('aria-current')).toBe('page');

    host.active.set('memories');
    await settle(fixture);
    expect(buttons().map((button) => button.getAttribute('aria-current'))).toEqual([null, 'page', null]);
    expect(buttons().map((button) => button.classList.contains('qt-tab-active'))).toEqual([false, true, false]);
  });

  it('hands the active tab’s id to the content template', async () => {
    expect(content()?.textContent).toBe('Showing details');
    host.active.set('wardrobe');
    await settle(fixture);
    expect(content()?.textContent).toBe('Showing wardrobe');
  });

  it('puts the caller’s class on the content wrapper', async () => {
    host.contentClass.set('qt-card-stack');
    await settle(fixture);
    expect(content()?.parentElement?.className).toBe('qt-card-stack');
  });

  it('follows a change to the list of tabs', async () => {
    host.tabs.set([{ id: 'details', label: 'Details' }]);
    await settle(fixture);
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(['Details']);
  });

  it('takes its accessible name from the caller, and draws no content without a template', async () => {
    clearBody();
    await settle(mount(Bare).fixture);
    expect(nav().getAttribute('aria-label')).toBe('Project sections');
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]?.getAttribute('aria-current')).toBe('page');
    expect(nav().parentElement?.nextElementSibling?.children).toHaveLength(0);
  });
});
