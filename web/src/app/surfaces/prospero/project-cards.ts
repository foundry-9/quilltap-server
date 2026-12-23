import { Injector, inject, runInInjectionContext, signal, type Signal } from '@angular/core';

import { allProjectCards, projectVisitedKey, type ProjectCardState } from '@/lib/projects/project-page';
import type { PersistentStateCodec } from '@/lib/ui/persistent-state';

import { persistentState } from '../../ui/persistent-state';

/** Anything written under the key means the project was visited. */
const visitedCodec: PersistentStateCodec<boolean> = { parse: (raw) => raw !== '', serialize: String };

export interface ProjectCards {
  /** Which cards are open. */
  open: Signal<ProjectCardState>;
  toggle: (card: keyof ProjectCardState) => void;
  /** Read whether the project was visited before, and note that it now has been. Called once, when the id is known. */
  visit: (projectId: string) => void;
}

/**
 * Which cards of a project's page are open: all of them the first time the
 * project is visited in this browser, none after. The port of
 * `useProjectCardState` (`app/prospero/[id]/hooks/useProjectCardState.ts`).
 */
export function injectProjectCards(): ProjectCards {
  const injector = inject(Injector);
  const open = signal(allProjectCards(true));
  return {
    open: open.asReadonly(),
    toggle: (card) => open.update((cards) => ({ ...cards, [card]: !cards[card] })),
    visit: (projectId) => {
      const visited = runInInjectionContext(injector, () =>
        persistentState(projectVisitedKey(projectId), false, visitedCodec),
      );
      open.set(allProjectCards(!visited()));
      visited.set(true);
    },
  };
}
