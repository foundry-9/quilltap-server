import { Injectable, computed, inject, type Signal, type Type } from '@angular/core';

import { WorkspaceSession } from './session';

/**
 * THE START-UP GATE'S SLOT (5.0 port: phase A5 fills it).
 *
 * The workspace shell draws the rail, the toolbar and the tabs only while the
 * gate is open; while it is shut it draws the gate's screen in their place.
 * In React this is the top of `AppLayout` (`components/layout/app-layout.tsx`):
 * the start-up progress screen holds the app until the session has resolved
 * and the server's background work has settled.
 *
 * Until A5 lands, the default below opens as soon as the session is known and
 * shows one waiting line meanwhile. A5 provides its own at the app root, with
 * nothing else in the shell to change:
 *
 *     { provide: StartupGate, useExisting: TheStartupGateOfA5 }
 *
 * where `open` turns true once start-up has settled (and after any reload A5
 * wants) and `screen` is its progress screen.
 */
@Injectable({ providedIn: 'root', useFactory: () => new SessionStartupGate() })
export abstract class StartupGate {
  /** Whether the workspace may be drawn. */
  abstract readonly open: Signal<boolean>;
  /** What to draw while the gate is shut; null for the shell's one waiting line. */
  abstract readonly screen: Type<unknown> | null;
}

/** The default gate: open once the session is known. */
class SessionStartupGate extends StartupGate {
  private readonly session = inject(WorkspaceSession);
  readonly open = computed(() => this.session.status() === 'authenticated');
  readonly screen = null;
}
