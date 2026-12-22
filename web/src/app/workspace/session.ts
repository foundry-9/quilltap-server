import { Injectable, computed, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectInstanceReady } from '../data/instance-ready';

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
 * This class is the door between the workspace (phase A6) and the session,
 * which belongs to start-up (phase A5). Until A5 provides its own session at
 * the app root (`{ provide: WorkspaceSession, useExisting: … }`), the default
 * below reads `GET /api/v1/session` itself.
 */
@Injectable({ providedIn: 'root', useFactory: () => new FetchedWorkspaceSession() })
export abstract class WorkspaceSession {
  abstract readonly status: Signal<WorkspaceSessionStatus>;
  /** This instance's workspace scope id; null while unknown or when the server could not make one. */
  abstract readonly instanceId: Signal<string | null>;
  abstract readonly user: Signal<WorkspaceSessionUser | null>;
}

/** The fields of `GET /api/v1/session` the workspace reads. */
interface SessionAnswer {
  user?: WorkspaceSessionUser | null;
  instanceId?: string | null;
}

/** How often a live session is asked for again (React's five minutes). */
const SESSION_REFETCH_MS = 5 * 60 * 1000;
/** How soon to ask again while the server is not answering yet. */
const SESSION_RETRY_MS = 5000;

/**
 * The default session: one read of `GET /api/v1/session`, made once the
 * instance is ready (the route answers 503 before first-run setup and 423
 * while locked, #649). While no answer has come the status is `loading`, as
 * React's is; a live session is kept through a failed refetch (#683).
 */
class FetchedWorkspaceSession extends WorkspaceSession {
  private readonly ready = injectInstanceReady();
  private readonly query = injectQuery(() => ({
    queryKey: queryKeys.session.current,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<SessionAnswer>('/api/v1/session', { signal }),
    enabled: this.ready(),
    refetchInterval: (query: { state: { data: SessionAnswer | undefined } }) =>
      query.state.data?.user ? SESSION_REFETCH_MS : SESSION_RETRY_MS,
  }));

  readonly user = computed(() => this.query.data()?.user ?? null);
  readonly instanceId = computed(() => this.query.data()?.instanceId ?? null);
  readonly status = computed<WorkspaceSessionStatus>(() => (this.user() ? 'authenticated' : 'loading'));
}
