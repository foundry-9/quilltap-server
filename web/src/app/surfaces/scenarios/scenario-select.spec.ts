import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { CharacterScenario, GroupScenarioOption, ScenarioOption, ScenarioSelection } from '@/lib/ui/scenario/scenario-selection';

import { clearBody, mount, settle } from '../../testing/dom';
import { ScenarioSelect } from './scenario-select';
import { choose } from './testing';

// Mirrors the dropdown's part of `components/scenario/__tests__/scenario-selection.test.tsx`.

const option = (path: string, name: string, extra: Partial<ScenarioOption> = {}): ScenarioOption => ({
  path,
  filename: path,
  name,
  isDefault: false,
  body: '',
  ...extra,
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenarioSelect],
  template: `
    <qt-scenario-select
      selectId="picker"
      label="Scenario"
      [selection]="selection()"
      [projectScenarios]="project()"
      [generalScenarios]="general()"
      [groupScenarios]="groups()"
      [characterScenarios]="own()"
      characterDefaultScenarioId="sc-2"
      [browsable]="browsable()"
      [disabled]="disabled()"
      (changed)="changed($event)"
      (browseAsked)="asked()"
    />
  `,
})
class Host {
  readonly selection = signal<ScenarioSelection>({ kind: 'custom' });
  readonly project = signal<ScenarioOption[]>([]);
  readonly general = signal<ScenarioOption[]>([]);
  readonly groups = signal<GroupScenarioOption[]>([]);
  readonly own = signal<CharacterScenario[] | null>(null);
  readonly browsable = signal(true);
  readonly disabled = signal(false);
  readonly changed = vi.fn();
  readonly asked = vi.fn();
}

let fixture: ComponentFixture<Host>;
let host: Host;
const select = () => document.querySelector('select')!;
const drawn = () =>
  [...select().querySelectorAll('optgroup')].map((g) => [g.label, ...[...g.querySelectorAll('option')].map((o) => o.textContent)]);

beforeEach(async () => {
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  await settle(fixture);
});
afterEach(clearBody);

describe('ScenarioSelect', () => {
  it('offers Custom, and to browse only where the surface can', async () => {
    expect([...select().options].map((o) => o.textContent)).toEqual(['Custom...', 'Browse all scenarios…']);
    expect(select().id).toBe('picker');
    expect([...select().classList].sort()).toEqual(['mb-2', 'qt-select']);
    expect(select().getAttribute('aria-label')).toBe('Scenario');
    host.browsable.set(false);
    host.disabled.set(true);
    await settle(fixture);
    expect(select().options).toHaveLength(1);
    expect(select().disabled).toBe(true);
  });

  it('lists the tiers in title order, with their marks', async () => {
    host.project.set([option('z.md', 'Zoo'), option('a.md', 'The Arcade', { isDefault: true, description: 'Coins' })]);
    host.general.set([option('m.md', 'Moor', { archived: true })]);
    const member = (path: string, name: string, groupId: string, groupName: string) => ({ ...option(path, name), groupId, groupName });
    host.groups.set([member('y.md', 'Yard', 'g1', 'Club'), member('q.md', 'Quay', 'g2', 'Crew'), member('b.md', 'Barn', 'g1', 'Club')]);
    host.own.set([
      { id: 'sc-1', title: 'Study', content: '' },
      { id: 'sc-2', title: 'Attic', content: '' },
    ]);
    await settle(fixture);
    expect(drawn()).toEqual([
      ['Project Scenarios', 'The Arcade (project default) — Coins', 'Zoo'],
      ['General Scenarios', 'Moor (archived)'],
      ['Group Scenarios: Club', 'Barn', 'Yard'],
      ['Group Scenarios: Crew', 'Quay'],
      ['Character Scenarios', 'Attic (character default)', 'Study'],
    ]);
  });

  it('reports a pick as a selection of its tier', async () => {
    host.groups.set([{ ...option('q.md', 'Quay'), groupId: 'g2', groupName: 'Crew' }]);
    await settle(fixture);
    await choose(fixture, select(), 'group:g2:q.md');
    expect(host.changed).toHaveBeenCalledExactlyOnceWith({ kind: 'group', groupId: 'g2', path: 'q.md' });
  });

  it('shows the selection it is given, not the last click', async () => {
    host.general.set([option('m.md', 'Moor'), option('n.md', 'Nave')]);
    host.selection.set({ kind: 'general', path: 'm.md' });
    await settle(fixture);
    expect(select().value).toBe('general:m.md');
    await choose(fixture, select(), 'general:n.md');
    expect(select().value).toBe('general:m.md');
    await choose(fixture, select(), '__browse__');
    expect(select().value).toBe('general:m.md');
    expect(host.asked).toHaveBeenCalledOnce();
    expect(host.changed).toHaveBeenCalledOnce();
  });

  it('shows Custom until the options that hold the selection arrive', async () => {
    host.selection.set({ kind: 'general', path: 'm.md' });
    await settle(fixture);
    expect(select().selectedOptions[0].textContent).toBe('Custom...');
    host.general.set([option('a.md', 'Abbey'), option('m.md', 'Moor')]);
    await settle(fixture);
    expect(select().value).toBe('general:m.md');
  });

  it('shows a pick from elsewhere by its label, and keeps the label when it is chosen again', async () => {
    const store: ScenarioSelection = { kind: 'store', mountPointId: 'mp-9', path: 'Scenarios/the-attic.md', label: 'Farhouse › The Attic' };
    host.selection.set(store);
    await settle(fixture);
    expect(drawn()).toEqual([['Elsewhere', 'Farhouse › The Attic']]);
    expect(select().value).toBe('store:mp-9:Scenarios/the-attic.md');
    await choose(fixture, select(), 'store:mp-9:Scenarios/the-attic.md');
    expect(host.changed).toHaveBeenCalledWith(store);
  });
});
