import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { clearBody } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { WorkspaceSession, type WorkspaceSessionStatus } from './session';
import { StartupGate } from './startup-gate';

describe('StartupGate (the default)', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  describe('with a session it is given', () => {
    const status = signal<WorkspaceSessionStatus>('loading');

    beforeEach(() => {
      status.set('loading');
      TestBed.configureTestingModule({
        providers: [
          {
            provide: WorkspaceSession,
            useValue: { status, instanceId: signal('test-instance'), user: signal({ id: 'u1', name: 'Test' }) },
          },
        ],
      });
    });

    it('is shut while the session is loading', () => {
      expect(TestBed.inject(StartupGate).open()).toBe(false);
    });

    it('opens when the session is authenticated', () => {
      const gate = TestBed.inject(StartupGate);
      status.set('authenticated');
      expect(gate.open()).toBe(true);
    });

    it('is shut for a session that is not signed in', () => {
      const gate = TestBed.inject(StartupGate);
      status.set('unauthenticated');
      expect(gate.open()).toBe(false);
    });

    it('follows the session if it is lost and found again', () => {
      const gate = TestBed.inject(StartupGate);
      status.set('authenticated');
      expect(gate.open()).toBe(true);
      status.set('loading');
      expect(gate.open()).toBe(false);
      status.set('authenticated');
      expect(gate.open()).toBe(true);
    });

    it('has no screen of its own: the shell draws its one waiting line', () => {
      expect(TestBed.inject(StartupGate).screen).toBeNull();
    });

    it('is one gate for the whole app', () => {
      expect(TestBed.inject(StartupGate)).toBe(TestBed.inject(StartupGate));
    });
  });

  describe('with the session read from the server', () => {
    let queryClient: QueryClient;

    afterEach(() => {
      queryClient.clear();
    });

    it('opens once the server has named the session’s user', async () => {
      vi.stubGlobal(
        'fetch',
        routedFetch({
          'GET /api/v1/system/unlock': { state: 'resolved' },
          'GET /api/v1/session': { user: { id: 'u-1', name: 'Ottoline Vance' }, instanceId: 'inst-1' },
        }).fetchImpl,
      );
      queryClient = createTestQueryClient();
      configureQueryTestBed(queryClient);

      const gate = TestBed.inject(StartupGate);
      expect(gate.open()).toBe(false);
      await vi.waitFor(() => {
        TestBed.tick();
        expect(gate.open()).toBe(true);
      });
    });
  });

  it('gives way to a gate provided at the app root', () => {
    const open = signal(false);
    TestBed.configureTestingModule({ providers: [{ provide: StartupGate, useValue: { open, screen: null } }] });
    const gate = TestBed.inject(StartupGate);
    expect(gate.open()).toBe(false);
    open.set(true);
    expect(gate.open()).toBe(true);
  });
});
