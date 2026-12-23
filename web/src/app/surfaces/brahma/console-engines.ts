import { Injectable, computed } from '@angular/core';

import { injectConnectionProfiles } from '../../data/profiles';
import type { ConsoleModelChoice } from '../../ui/console-model-picker';

/** A connection profile the Console can run on. */
export interface ConsoleEngine extends ConsoleModelChoice {
  isDefault: boolean;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The Console is a tool loop, and the server refuses a profile that allows none. */
const enginesOf = (rows: Record<string, unknown>[]): ConsoleEngine[] =>
  rows
    .filter((row) => row['allowToolUse'] !== false)
    .map((row) => ({
      id: text(row['id']),
      name: text(row['name']),
      provider: text(row['provider']),
      modelName: text(row['modelName']),
      isDefault: row['isDefault'] === true,
    }));

/** The engines every Console chooses from: what `BrahmaConsoleProvider` shares (`components/providers/brahma-console-provider.tsx`). */
@Injectable({ providedIn: 'root' })
export class ConsoleEngines {
  private readonly profiles = injectConnectionProfiles<Record<string, unknown>, ConsoleEngine[]>({ select: enginesOf, staleTime: Infinity });

  readonly all = computed(() => this.profiles.data() ?? []);
  readonly isEligible = computed(() => this.all().length > 0);
  /** The list has been read, so an empty one means there are none. */
  readonly known = computed(() => this.profiles.data() !== undefined);
  readonly error = computed(() => (this.known() ? null : this.profiles.error()));

  readAgain(): void {
    void this.profiles.refetch();
  }
}
