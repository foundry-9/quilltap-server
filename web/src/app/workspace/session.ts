import { Injectable, computed, inject, type Signal } from '@angular/core';

import { SessionService } from '../startup/session.service';

/** Where the session stands: React's `SessionStatus`. */
export type WorkspaceSessionStatus = 'loading' | 'authenticated' | 'unauthenticated';

/** The session's user, as the rail's profile button reads it. */
export interface WorkspaceSessionUser {
  id: string;
  name?: string | null;
  image?: string | null;
}

/**
 * What the workspace needs of the session (React's `useSession()`,
 * `components/providers/session-provider.tsx`): whether there is one, the
 * instance's workspace scope id (the saved layout is keyed by it, #663), and
 * the user for the profile button.
 *
 * The session itself is start-up's (`SessionService`, phase A5), the only
 * caller of `GET /api/v1/session`; this class is the workspace's narrow view
 * of it, and asks the server nothing. It is a class of its own so a spec can
 * hand the workspace a session it steers (`testing/workspace.ts`).
 */
@Injectable({ providedIn: 'root', useFactory: () => new StartupWorkspaceSession() })
export abstract class WorkspaceSession {
  abstract readonly status: Signal<WorkspaceSessionStatus>;
  /** This instance's workspace scope id; null while unknown or when the server could not make one. */
  abstract readonly instanceId: Signal<string | null>;
  abstract readonly user: Signal<WorkspaceSessionUser | null>;
}

/** The session as start-up holds it. */
class StartupWorkspaceSession extends WorkspaceSession {
  private readonly session = inject(SessionService);

  readonly status = this.session.status;
  readonly instanceId = computed(() => this.session.data()?.instanceId ?? null);
  readonly user = computed<WorkspaceSessionUser | null>(() => this.session.data()?.user ?? null);
}
