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
  /** One key at a time, each added to whatever the box then holds. */
  const press = async (id: string, keys: string) => {
    for (const key of keys) await type(id, box(id).value + key);
  };
  const leave = async (id: string) => {
    box(id).dispatchEvent(new Event('blur'));
    await settle(fixture);
  };
  return { host: fixture.componentInstance, element, box, type, press, leave, refresh: () => settle(fixture) };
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

  it('leaves an amount as it is typed, one key at a time', async () => {
    const { host, box, press } = open();
    await press('autonomous-budget-spend', '2.50');
    expect(host.value().budgetEstimatedSpendCapUSD).toBe(2.5);
    expect(box('autonomous-budget-spend').value).toBe('2.50');
  });

  it('reads a pasted number with its thousands separated, and leaves it so', async () => {
    const { host, box, type } = open();
    await type('autonomous-budget-tokens', '1,000,000');
    expect(host.value().budgetMaxTokens).toBe(1_000_000);
    expect(box('autonomous-budget-tokens').value).toBe('1,000,000');
  });

  it.each([
    ['autonomous-freshness', 'scheduleFreshnessHours', '12 hours', 'number of hours'],
    ['autonomous-budget-turns', 'budgetMaxTurns', '12.7', 'whole number'],
    ['autonomous-budget-tokens', 'budgetMaxTokens', '100k', 'whole number'],
    ['autonomous-budget-wall', 'budgetMaxWallClockMinutes', '-3', 'whole number'],
    ['autonomous-budget-spend', 'budgetEstimatedSpendCapUSD', '0', 'sum in dollars'],
  ] as const)('%s: says what it cannot read, and stores none of it', async (id, field, text, note) => {
    const { host, element, box, type, leave } = open();
    await type(id, text);
    expect(host.value()[field]).toBeNull();
    // Not while it is still being typed.
    expect(element.querySelector('[role="alert"]')).toBeNull();
    await leave(id);
    expect(box(id).value).toBe(text);
    expect(box(id).getAttribute('aria-invalid')).toBe('true');
    const alert = element.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(note);
    expect(box(id).getAttribute('aria-describedby')).toBe(alert.id);

    await type(id, '7');
    expect(host.value()[field]).toBe(7);
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(box(id).hasAttribute('aria-invalid')).toBe(false);
  });

  it('takes a blank for "not set", without a word', async () => {
    const { host, element, type, leave } = open();
    await type('autonomous-budget-spend', '4');
    await type('autonomous-budget-spend', '');
    await leave('autonomous-budget-spend');
    expect(host.value().budgetEstimatedSpendCapUSD).toBeNull();
    expect(element.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows a value changed from outside in place of what was typed', async () => {
    const { host, box, type, refresh } = open();
    await type('autonomous-budget-tokens', '1,000');
    host.change({ budgetMaxTokens: 2500 });
    await refresh();
    expect(box('autonomous-budget-tokens').value).toBe('2500');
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
