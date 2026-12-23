import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../../testing/dom';
import { ScenarioRow } from './scenario-row';
import { button, scenario } from './testing';

// Mirrors `components/scenarios/__tests__/ScenarioRow.test.tsx`; the menu's own keys are `item-action-menu.spec.ts`'s.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenarioRow],
  template: `
    <ul>
      <li
        qtScenarioRow
        [scenario]="scenario()"
        scopeLabel="project"
        (defaultChosen)="told('default')"
        (edited)="told('Edit')"
        (renamed)="told('Rename')"
        (deleted)="told('Delete')"
        (archiveToggled)="told('Archive')"
      ></li>
    </ul>
  `,
})
class Host {
  readonly scenario = signal(scenario());
  readonly told = vi.fn();
}

let fixture: ComponentFixture<Host>;
let host: Host;
const row = () => document.querySelector('li')!;
const radio = () => document.querySelector<HTMLInputElement>('input[type="radio"]')!;

beforeEach(() => {
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
});
afterEach(clearBody);

async function show(overrides: Parameters<typeof scenario>[0]) {
  host.scenario.set(scenario(overrides));
  await settle(fixture);
}

describe('ScenarioRow', () => {
  it('is the list item, with the name, the file and the description', async () => {
    expect(row().parentElement!.tagName).toBe('UL');
    expect(row().className).toBe('py-3 flex items-start gap-3');
    expect(row().querySelector('h4')!.textContent).toBe('The Tavern');
    expect(row().textContent).toContain('tavern.md');
    expect(row().querySelector('p')!.textContent).toBe('A cozy inn at the crossroads.');
    expect(row().querySelector('.qt-badge')).toBeNull();
    await show({ description: undefined });
    expect(row().querySelector('p')).toBeNull();
  });

  it('badges the default and the archived', async () => {
    await show({ isDefault: true });
    expect(row().querySelector('.qt-badge-primary')!.textContent).toBe('Default');
    expect(radio().title).toBe('project default');
    await show({ archived: true });
    expect(row().querySelector('.qt-badge-secondary')!.textContent).toBe('Archived');
    expect(row().querySelector('.qt-badge-primary')).toBeNull();
  });

  it('asks to be the default, and shows it only once it is', async () => {
    expect(radio().getAttribute('aria-label')).toBe('Set The Tavern as project default');
    expect(radio().title).toBe('Set as project default');
    radio().click();
    await settle(fixture);
    expect(host.told).toHaveBeenCalledExactlyOnceWith('default');
    expect(radio().checked).toBe(false);
    await show({ isDefault: true });
    expect(radio().checked).toBe(true);
  });

  it('bars an archived scenario from being the default', async () => {
    await show({ archived: true });
    expect(radio().disabled).toBe(true);
    expect(radio().title).toBe('Archived scenarios cannot be the default');
  });

  it('reports each action, from the buttons and from the menu', async () => {
    const actions = ['Edit', 'Rename', 'Archive', 'Delete'];
    for (const name of actions) button(name).click();
    expect(host.told.mock.calls.flat()).toEqual(actions);
    host.told.mockClear();
    for (const name of actions) {
      button('More actions for The Tavern').click();
      await settle(fixture);
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(items.map((item) => item.textContent!.trim())).toEqual(actions);
      items.find((item) => item.textContent!.trim() === name)!.click();
      await settle(fixture);
      expect(document.querySelector('[role="menu"]')).toBeNull();
    }
    expect(host.told.mock.calls.flat()).toEqual(actions);
  });

  it('offers Restore for an archived scenario', async () => {
    expect(button('Archive').title).toBe('Hide this scenario from the pickers');
    await show({ archived: true });
    expect(button('Archive')).toBeUndefined();
    expect(button('Restore').title).toBe('Restore this scenario to the pickers');
  });
});
