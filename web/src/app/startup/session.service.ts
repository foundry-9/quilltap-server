import { effect, Injectable, signal, untracked, type Signal } from '@angular/core';

import { injectInstanceReady } from '../data/instance-ready';

/** The one user of the instance, as `GET /api/v1/session` reports them. */
export interface SessionUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
}

export interface Session {
  user: SessionUser;
  expires: string;
  /** This instance's workspace scope id; the saved tab layout is keyed by it (#663). */
  instanceId?: string | null;
}

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated';

/** How often the session is asked for again, once it has answered. */
export const SESSION_REFETCH_MS = 5 * 60 * 1000;

/** How often it is asked again while the server is not ready (a 5xx, a 423, no answer). */
export const SESSION_RETRY_MS = 5000;

const SESSION_URL = '/api/v1/session';

/**
 * The session: the port of `CustomSessionProvider` and `useSession`
 * (`components/providers/session-provider.tsx`).
 *
 * A Quilltap instance has one user and no login, so the session route always
 * answers with that user once the instance is ready. The route answers 503
 * before first-run set-up and 423 while the key is locked, so nothing is asked
 * until `injectInstanceReady` says yes (#649); until then `status` is
 * `loading`.
 *
 * - A 5xx, a 423 or a request that never arrived is the server not being ready:
 *   ask again every five seconds. A 5xx or 423 clears the session and shows
 *   `loading`; a request that never arrived keeps a live session (#683).
 * - Any other refusal is the server's deliberate answer: keep a live session,
 *   and ask again on the five-minute interval.
 */
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly session = signal<Session | null>(null);
  private readonly state = signal<SessionStatus>('loading');
  private readonly serverNotReady = signal(false);
  private readonly instanceReady = injectInstanceReady();

  /** The session, or null while there is none. */
  readonly data: Signal<Session | null> = this.session.asReadonly();

  readonly status: Signal<SessionStatus> = this.state.asReadonly();

  constructor() {
    // The first read once the instance is ready, then one every five minutes.
    effect((onCleanup) => {
      if (!this.instanceReady()) return;
      untracked(() => void this.update());
      const interval = setInterval(() => void this.update(), SESSION_REFETCH_MS);
      onCleanup(() => clearInterval(interval));
    });

    // While the server is not ready, ask more often so the session resolves
    // as soon as it is.
    effect((onCleanup) => {
      if (!this.instanceReady() || !this.serverNotReady()) return;
      const retry = setInterval(() => void this.update(), SESSION_RETRY_MS);
      onCleanup(() => clearInterval(retry));
    });
  }

  /** Ask the server for the session now. Answers the session, or null. */
  async update(): Promise<Session | null> {
    try {
      const response = await fetch(SESSION_URL, { credentials: 'include' });

      if (!response.ok) {
        if (response.status === 423 || (response.status >= 500 && response.status < 600)) {
          this.session.set(null);
          this.state.set('loading');
          this.serverNotReady.set(true);
          return null;
        }
        console.error('Failed to fetch session, will retry', { status: response.status });
        this.serverNotReady.set(false);
        this.holdSessionWhileRetrying();
        return null;
      }
      this.serverNotReady.set(false);

      const data = (await response.json()) as { user?: SessionUser; expires: string; instanceId?: unknown };

      if (data.user) {
        const next: Session = {
          user: data.user,
          expires: data.expires,
          instanceId: typeof data.instanceId === 'string' ? data.instanceId : null,
        };
        this.session.set(next);
        this.state.set('authenticated');
        return next;
      }
      this.session.set(null);
      this.state.set('unauthenticated');
      return null;
    } catch (error) {
      console.error('Failed to fetch session, retrying shortly:', error);
      this.holdSessionWhileRetrying();
      this.serverNotReady.set(true);
      return null;
    }
  }

  /** Keep a live session as it is; otherwise stay `loading` until an answer comes. */
  private holdSessionWhileRetrying(): void {
    console.debug('[Session] Session fetch failed; keeping a live session, else loading, while retrying');
    this.state.update((previous) => (previous === 'authenticated' ? previous : 'loading'));
  }
}
