/** A setting that is on, off or inherited, as its select's value. */
export type TriStateValue = 'inherit' | 'enabled' | 'disabled';

export function triStateValue(setting: boolean | null | undefined): TriStateValue {
  if (setting === null || setting === undefined) return 'inherit';
  return setting ? 'enabled' : 'disabled';
}

export function triStateSetting(value: string): boolean | null {
  return value === 'inherit' ? null : value === 'enabled';
}
