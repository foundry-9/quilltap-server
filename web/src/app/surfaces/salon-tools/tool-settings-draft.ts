import { computed, type Signal } from '@angular/core';

import { currentToolNames } from '@/lib/tools/former-names';
import { sortedUnique } from '@/lib/ui/tool-settings';

import { draftOf } from '../../data/draft';

/** The unsaved switches of a tool settings dialog. */
export interface ToolSettingsDraft {
  readonly disabledTools: Signal<ReadonlySet<string>>;
  readonly disabledGroups: Signal<ReadonlySet<string>>;
  readonly dirty: Signal<boolean>;
  setTools(next: Iterable<string>): void;
  setGroups(next: Iterable<string>): void;
}

/**
 * The two lists a chat or a project keeps of what is switched off, as a draft
 * a re-read never overwrites: the port of `useToolSettingsDraft`. A tool
 * switched off under a former name shows as off, and is saved under its name
 * of today.
 */
export function toolSettingsDraft(storedTools: () => readonly string[], storedGroups: () => readonly string[]): ToolSettingsDraft {
  const tools = draftOf(() => sortedUnique(currentToolNames(storedTools())));
  const groups = draftOf(() => sortedUnique(storedGroups()));
  return {
    disabledTools: computed(() => new Set(tools.value())),
    disabledGroups: computed(() => new Set(groups.value())),
    dirty: computed(() => tools.dirty() || groups.dirty()),
    setTools: (next) => tools.set(sortedUnique(next)),
    setGroups: (next) => groups.set(sortedUnique(next)),
  };
}
