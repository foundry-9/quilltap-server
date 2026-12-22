import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { SessionService, type Session, type SessionStatus } from '../startup/session.service';
import { WorkspaceSession } from './session';

describe('WorkspaceSession (the default: start-up\'s session)', () => {
  const data = signal<Session | null>(null);
  const status = signal<SessionStatus>('loading');
  const update = vi.fn();

  beforeEach(() => {
    data.set(null);
    status.set('loading');
    vi.stubGlobal('fetch', vi.fn());
    TestBed.configureTestingModule({ providers: [{ provide: SessionService, useValue: { data, status, update } }] });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('is loading, with no user and no instance, until start-up\'s session answers', () => {
    const session = TestBed.inject(WorkspaceSession);
    expect(session.status()).toBe('loading');
    expect(session.user()).toBeNull();
    expect(session.instanceId()).toBeNull();
  });

  it('follows start-up\'s session: its status, its user and the instance\'s scope id', () => {
    const session = TestBed.inject(WorkspaceSession);
    data.set({
      user: { id: 'user-1', email: 'writer@example.test', name: 'Odalys Fenwick' },
      expires: '2099-01-01T00:00:00.000Z',
      instanceId: 'inst-1',
    });
    status.set('authenticated');
    expect(session.status()).toBe('authenticated');
    expect(session.user()).toMatchObject({ id: 'user-1', name: 'Odalys Fenwick' });
    expect(session.instanceId()).toBe('inst-1');

    data.set(null);
    status.set('unauthenticated');
    expect(session.status()).toBe('unauthenticated');
    expect(session.user()).toBeNull();
    expect(session.instanceId()).toBeNull();
  });

  it('has no instance id when the server could not make one', () => {
    const session = TestBed.inject(WorkspaceSession);
    data.set({ user: { id: 'user-1', email: 'writer@example.test' }, expires: '2099-01-01T00:00:00.000Z', instanceId: null });
    expect(session.instanceId()).toBeNull();
  });

  it('asks the server nothing itself: the session route has one caller, start-up\'s', () => {
    const session = TestBed.inject(WorkspaceSession);
    session.status();
    expect(fetch).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
