import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { AutonomousSettingsHint } from '@/lib/ui/new-chat/autonomous-settings-hint';
import { AUTONOMOUS_DEFAULTS } from '@/lib/ui/new-chat/new-chat-form';
import type { NewChatAutonomousState } from '@/lib/ui/new-chat/types';

import { clearBody, mount, settle } from '../../testing/dom';
import { AutonomousRoomCard } from './autonomous-room-card';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AutonomousRoomCard],
  template: `<qt-autonomous-room-card [value]="value()" [settingsHint]="hint()" (changed)="change($event)" />`,
})
class Host {
  readonly value = signal<NewChatAutonomousState>({ ...AUTONOMOUS_DEFAULTS, enabled: true });
  readonly hint = signal<AutonomousSettingsHint | undefined>(undefined);
  change(patch: Partial<NewChatAutonomousState>): void {
    this.value.update((previous) => ({ ...previous, ...patch }));
  }
}

function open() {
  const { fixture, element } = mount(Host);
  const box = (id: string) => element.querySelector<HTMLInputElement>(`#${id}`)!;
  const type = async (id: string, text: string) => {
    box(id).value = text;
    box(id).dispatchEvent(new Event('input'));
    await settle(fixture);
  };
  return { host: fixture.componentInstance, element, box, type, refresh: () => settle(fixture) };
}

afterEach(clearBody);

describe('qt-autonomous-room-card', () => {
  it('says when the schedule next fires, that it never will, or that it cannot be read', async () => {
    const { element, type } = open();
    expect(element.textContent).not.toContain('Next run:');
    await type('autonomous-cron', '0 4 * * *');
    expect(element.textContent).toMatch(/Next run: .+/);
    await type('autonomous-cron', '0 4 31 2 *');
    expect(element.textContent).toContain('Parses, but never fires from now.');
    await type('autonomous-cron', 'at teatime');
    expect(element.textContent).toContain('Invalid cron:');
  });

  it('reads numbers, and writes back what it understood', async () => {
    const { host, box, type } = open();
    await type('autonomous-budget-turns', '12');
    expect(host.value().budgetMaxTurns).toBe(12);
    await type('autonomous-budget-tokens', 'many');
    expect(host.value().budgetMaxTokens).toBeNull();
    expect(box('autonomous-budget-tokens').value).toBe('');
    await type('autonomous-budget-wall', '0');
    expect(host.value().budgetMaxWallClockMinutes).toBeNull();
    await type('autonomous-budget-spend', '1.5');
    expect(host.value().budgetEstimatedSpendCapUSD).toBe(1.5);
    // As React's controlled field: a point with nothing after it does not stay.
    await type('autonomous-budget-spend', '2.');
    expect(box('autonomous-budget-spend').value).toBe('2');
    await type('autonomous-freshness', '');
    expect(host.value().scheduleFreshnessHours).toBeNull();
  });

  it('names the operator’s defaults and holds to their policy', async () => {
    const { host, element, box, refresh } = open();
    expect(element.textContent).toContain('(currently: owner only)');
    expect(box('autonomous-freshness').placeholder).toBe('12');
    const destructive = () => element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!;
    destructive().click();
    await refresh();
    expect(host.value().runDestructiveToolsAllowed).toBe(true);

    host.hint.set({ visibilityDefault: 'household', destructiveToolPolicy: 'always_refuse', defaultFreshnessHours: 6 });
    await refresh();
    expect(element.textContent).toContain('(currently: household)');
    expect(box('autonomous-freshness').placeholder).toBe('6 (your default)');
    expect(destructive().disabled).toBe(true);
    expect(destructive().checked).toBe(false);
    expect(element.textContent).toContain('this cannot be overridden per room.');
  });

  it('chooses one visibility', async () => {
    const { host, element, refresh } = open();
    const radios = [...element.querySelectorAll<HTMLInputElement>('input[name="autonomous-visibility"]')];
    expect(radios.map((r) => r.checked)).toEqual([true, false, false, false]);
    for (const [index, value] of [[1, 'owner_only'], [2, 'household'], [3, 'open'], [0, null]] as const) {
      radios[index]!.click();
      await refresh();
      expect(host.value().runVisibility).toBe(value);
      expect(radios.findIndex((r) => r.checked)).toBe(index);
    }
  });

  it('counts only the billable tokens until told otherwise', async () => {
    const { host, element, refresh } = open();
    element.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await refresh();
    expect(host.value().budgetExcludeCacheHits).toBe(false);
  });
});
