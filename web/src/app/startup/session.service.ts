import { effect, inject, Injectable, signal, untracked, type Signal } from '@angular/core';

import { injectInstanceReady } from '../data/instance-ready';
import { ToastService, toastIdFor } from '../ui/toast.service';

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

const NOT_ANSWERING_TOAST = toastIdFor('session-not-answering');
export const NOT_ANSWERING =
  'The front desk is not answering just now. Nothing on this page has been cleared away, and Quilltap will keep ringing until somebody picks up.';

/**
 * The session.
 *
 * A Quilltap instance has one user and no login, so the session route always
 * answers with that user once the instance is ready. The route answers 503
 * before first-run set-up and 423 while the key is locked, so nothing is asked
 * until `injectInstanceReady` says yes (#649); until then `status` is
 * `loading`.
 *
 * - A 5xx or a request that never arrived is the server not being ready: keep a
 *   live session, so nothing on screen is taken down (#683), and ask again every
 *   five seconds. A 5xx over a live session is said once, in a toast that goes
 *   when the server answers.
 * - A 423 is the instance locked: the session is cleared, `status` is `loading`
 *   and `locked` says why, so the page is left for the unlock page (`qt-key-gate`).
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

  private readonly lockedState = signal(false);
  /** The last answer was that the instance waits for its passphrase. */
  readonly locked: Signal<boolean> = this.lockedState.asReadonly();

  private readonly toasts = inject(ToastService);
  /** The toast has been shown for this outage; closed by hand, it stays closed. */
  private saidNotAnswering = false;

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
        if (response.status === 423) {
          this.serverAnswered();
          this.session.set(null);
          this.state.set('loading');
          this.lockedState.set(true);
          this.serverNotReady.set(true);
          return null;
        }
        if (response.status >= 500 && response.status < 600) {
          this.holdSessionWhileRetrying();
          this.sayNotAnswering();
          this.serverNotReady.set(true);
          return null;
        }
        console.error('Failed to fetch session, will retry', { status: response.status });
        this.serverAnswered();
        this.holdSessionWhileRetrying();
        return null;
      }
      this.serverAnswered();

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

  private serverAnswered(): void {
    this.serverNotReady.set(false);
    this.lockedState.set(false);
    this.saidNotAnswering = false;
    this.toasts.dismiss(NOT_ANSWERING_TOAST);
  }

  /** Without a live session the start-up screen is up, and says it. */
  private sayNotAnswering(): void {
    if (this.saidNotAnswering || this.state() !== 'authenticated') return;
    this.saidNotAnswering = true;
    this.toasts.warning(NOT_ANSWERING, { id: NOT_ANSWERING_TOAST, duration: 'sticky' });
  }

  /** Keep a live session as it is; otherwise stay `loading` until an answer comes. */
  private holdSessionWhileRetrying(): void {
    console.debug('[Session] Session fetch failed; keeping a live session, else loading, while retrying');
    this.state.update((previous) => (previous === 'authenticated' ? previous : 'loading'));
  }
}
