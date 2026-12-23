/**
 * What a person chose in a select that shows a saved value, with the select
 * put back to that value: React's controlled `<select>`. The choice shows once
 * its save lands and the value follows; a refused save leaves what stands.
 */
export function takenChoice(select: HTMLSelectElement, saved: string): string {
  const chosen = select.value;
  select.value = saved;
  return chosen;
}

/** A setting that is on, off or inherited, as its select's value. */
export type TriStateValue = 'inherit' | 'enabled' | 'disabled';

export function triStateValue(setting: boolean | null | undefined): TriStateValue {
  if (setting === null || setting === undefined) return 'inherit';
  return setting ? 'enabled' : 'disabled';
}

export function triStateSetting(value: string): boolean | null {
  return value === 'inherit' ? null : value === 'enabled';
}
