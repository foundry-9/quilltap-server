import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { AutonomousRoomListResponse, AutonomousRoomRow } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../data/realtime.service';
import { clearBody, mount } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RecordedRequest, type RouteAnswer } from '../testing/query-harness';
import { ToastService } from '../ui/toast.service';
import { AutonomousRoomBadges } from './autonomous-room-badges';

const ROOMS = 'GET /api/v1/system/autonomous-rooms';

function room(overrides: Partial<AutonomousRoomRow>): AutonomousRoomRow {
  return {
    id: 'room-1',
    title: 'Lighthouse Keepers Debate',
    projectId: null,
    projectName: null,
    participants: [],
    runState: 'idle',
    runStateMessage: null,
    currentRunId: null,
    runStartedAt: null,
    runEndedAt: null,
    runPausedAccumMs: 0,
    runTurnsConsumed: 0,
    runTokensConsumed: 0,
    runSpendUSD: 0,
    scheduleCron: null,
    scheduleNextRunAt: null,
    scheduleLastRunAt: null,
    scheduleFreshnessWindowMs: null,
    budgetMaxTurns: null,
    budgetMaxTokens: null,
    budgetMaxWallClockMs: null,
    budgetEstimatedSpendCapUSD: null,
    runDestructiveToolsAllowed: 0,
    ...overrides,
  } as AutonomousRoomRow;
}

describe('qt-autonomous-room-badges', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<AutonomousRoomBadges>;
  let requests: RecordedRequest[];
  let rooms: AutonomousRoomRow[];
  const connected = signal(true);
  const realtime = {
    connected,
    refetchInterval: (pollMs: number | false) => (pollMs === false || connected() ? false : pollMs),
  };

  const badges = () => [...document.querySelectorAll<HTMLElement>('.qt-autonomous-badge')];
  const button = (index = 0) => badges()[index]?.querySelector('button') as HTMLButtonElement;
  const gets = () => requests.filter((request) => request.method === 'GET');
  const posts = () => requests.filter((request) => request.method === 'POST');

  /** Faked timers: let the pending read land, then draw. */
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };

  const start = async (extraRoutes: Record<string, RouteAnswer> = {}) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2031-03-04T10:00:00.000Z'));
    const routed = routedFetch({ [ROOMS]: (): AutonomousRoomListResponse => ({ rooms }), ...extraRoutes });
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
    fixture = mount(AutonomousRoomBadges, [{ provide: RealtimeService, useValue: realtime }]).fixture;
    await advance(0);
  };

  beforeEach(() => {
    connected.set(true);
    rooms = [];
  });

  afterEach(() => {
    fixture.destroy();
    queryClient.clear();
    clearBody();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('draws nothing when no room is idle, paused or running', async () => {
    rooms = [room({ id: 'a', runState: 'stopped' }), room({ id: 'b', runState: 'error' }), room({ id: 'c', runState: null })];
    await start();
    expect(gets()).toHaveLength(1);
    expect(gets()[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(document.querySelector('.qt-autonomous-badge-group')).toBeNull();
  });

  it('draws one badge per idle, paused or running room, with its label, readout and link', async () => {
    rooms = [
      room({
        id: 'run',
        title: 'Lighthouse Keepers Debate',
        projectName: 'Harbour Almanac',
        runState: 'running',
        budgetMaxTokens: 4096,
        runTokensConsumed: 1024,
      }),
      room({ id: 'pau', title: 'Tin Whistle', runState: 'paused', budgetMaxTurns: 12, runTurnsConsumed: 5 }),
      room({ id: 'idl', title: '', runState: 'idle' }),
      room({ id: 'gone', runState: 'stopped' }),
    ];
    await start();

    expect(badges()).toHaveLength(3);
    const [running, paused, idle] = badges() as [HTMLElement, HTMLElement, HTMLElement];

    expect(running.className).toBe('qt-autonomous-badge qt-autonomous-badge-running');
    expect(running.getAttribute('title')).toBe(
      `Harbour Almanac\nLighthouse Keepers Debate\ntokens: ${(1024).toLocaleString()}/${(4096).toLocaleString()}\nstatus: running`,
    );
    const link = running.querySelector('a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/salon/run');
    expect(link.className).toBe('qt-autonomous-badge-link');
    expect([...link.querySelectorAll('span')].map((span) => span.textContent)).toEqual(['HA:LKD', '3K']);
    expect(button(0).getAttribute('aria-label')).toBe('Pause HA:LKD');
    expect(button(0).getAttribute('title')).toBe('Pause');
    expect(button(0).className).toBe('qt-autonomous-badge-button');
    expect((button(0).querySelector('qt-icon') as HTMLElement).dataset['icon']).toBe('pause');
    expect((button(0).querySelector('qt-icon') as HTMLElement).className).toContain('w-2.5 h-2.5');

    expect(paused.className).toBe('qt-autonomous-badge qt-autonomous-badge-idle');
    expect(paused.getAttribute('title')).toBe('(no project)\nTin Whistle\nmessages: 5/12\nstatus: paused');
    expect([...paused.querySelectorAll('a span')].map((span) => span.textContent)).toEqual(['TW', '7']);
    expect(button(1).getAttribute('aria-label')).toBe('Resume TW');
    expect(button(1).getAttribute('title')).toBe('Resume');
    expect((button(1).querySelector('qt-icon') as HTMLElement).dataset['icon']).toBe('play');

    expect(idle.className).toBe('qt-autonomous-badge qt-autonomous-badge-idle');
    expect(idle.getAttribute('title')).toBe('(no project)\n(untitled autonomous room)\nno budget set\nstatus: idle');
    expect([...idle.querySelectorAll('a span')].map((span) => span.textContent)).toEqual(['u']);
    expect(button(2).getAttribute('aria-label')).toBe('Start u');
    expect(button(2).getAttribute('title')).toBe('Start');
  });

  it('abbreviates token budgets in binary thousands', async () => {
    rooms = [
      room({ id: 'a', runState: 'idle', budgetMaxTokens: 900 }),
      room({ id: 'b', runState: 'idle', budgetMaxTokens: 1536 }),
      room({ id: 'c', runState: 'idle', budgetMaxTokens: 20 * 1024 }),
      room({ id: 'd', runState: 'idle', budgetMaxTokens: 2 * 1024 * 1024 }),
      room({ id: 'e', runState: 'idle', budgetMaxTokens: 3 * 1024 * 1024 * 1024 }),
      room({ id: 'f', runState: 'idle', budgetMaxTokens: 100, runTokensConsumed: 500 }),
    ];
    await start();
    expect(badges().map((badge) => badge.querySelector('a span:last-child')?.textContent)).toEqual([
      '900',
      '1.5K',
      '20K',
      '2M',
      '3B',
      '0',
    ]);
  });

  it('counts a running room’s time budget down by the shared clock, without asking the server', async () => {
    rooms = [
      room({
        id: 'timed',
        title: 'Night Watch',
        runState: 'running',
        budgetMaxWallClockMs: 10 * 60_000,
        runStartedAt: '2031-03-04T09:58:00.000Z',
        runPausedAccumMs: 30_000,
      }),
    ];
    await start();
    const readout = () => badges()[0]?.querySelector('a span:last-child')?.textContent;
    expect(readout()).toBe('8:30');
    expect(badges()[0]?.getAttribute('title')).toBe('(no project)\nNight Watch\ntime: 1:30/10:00\nstatus: running');

    await advance(5_000);
    expect(readout()).toBe('8:25');
    expect(gets()).toHaveLength(1);
  });

  it('holds a paused room’s time readout at where its run stopped', async () => {
    rooms = [
      room({
        id: 'held',
        runState: 'paused',
        budgetMaxWallClockMs: 5 * 60_000,
        runStartedAt: '2031-03-04T09:50:00.000Z',
        runEndedAt: '2031-03-04T09:52:00.000Z',
      }),
      room({ id: 'fresh', runState: 'idle', budgetMaxWallClockMs: 90_000 }),
    ];
    await start();
    const readouts = () => badges().map((badge) => badge.querySelector('a span:last-child')?.textContent);
    expect(readouts()).toEqual(['3:00', '1:30']);
    await advance(5_000);
    expect(readouts()).toEqual(['3:00', '1:30']);
  });

  it('pauses a running room: the badge flips at once, the POST names the verb, and the list is read again', async () => {
    rooms = [room({ id: 'run', title: 'Night Watch', runState: 'running' })];
    await start({ 'POST /api/v1/chats/run/autonomous-room?action=pause': { success: true } });
    // Hold the POST open, so what shows while it is in flight can be read.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const routed = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') await held;
      return routed(input, init);
    });

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    const outer = vi.fn();
    badges()[0]?.addEventListener('click', outer);
    button().dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    await advance(0);
    await advance(0);

    expect(posts()).toHaveLength(0);
    expect(badges()[0]?.className).toBe('qt-autonomous-badge qt-autonomous-badge-idle');
    expect(button().getAttribute('aria-label')).toBe('Resume NW');
    expect(button().disabled).toBe(true);

    rooms = [room({ id: 'run', title: 'Night Watch', runState: 'paused' })];
    release();
    await advance(0);
    await advance(0);

    expect(posts().map((request) => request.url)).toEqual(['/api/v1/chats/run/autonomous-room?action=pause']);

    expect(button().disabled).toBe(false);
    expect(gets()).toHaveLength(2);
    expect(queryClient.getQueryData<AutonomousRoomListResponse>(queryKeys.system.autonomousRooms)?.rooms[0]?.runState).toBe('paused');
  });

  it('resumes a paused room and starts an idle one', async () => {
    rooms = [room({ id: 'pau', runState: 'paused' }), room({ id: 'idl', runState: 'idle' })];
    await start({
      'POST /api/v1/chats/pau/autonomous-room?action=resume': { success: true },
      'POST /api/v1/chats/idl/autonomous-room?action=start': { success: true },
    });

    button(0).click();
    await advance(0);
    await advance(0);
    button(1).click();
    await advance(0);
    await advance(0);

    expect(posts().map((request) => request.url)).toEqual([
      '/api/v1/chats/pau/autonomous-room?action=resume',
      '/api/v1/chats/idl/autonomous-room?action=start',
    ]);
  });

  it('rolls the badge back and says why in an error toast when the server refuses', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    rooms = [room({ id: 'idl', title: 'Night Watch', runState: 'idle' })];
    await start({
      'POST /api/v1/chats/idl/autonomous-room?action=start': () =>
        jsonResponse({ error: 'The room has no connection profile' }, 409),
    });

    button().click();
    await advance(0);
    await advance(0);

    expect(badges()[0]?.className).toBe('qt-autonomous-badge qt-autonomous-badge-idle');
    expect(button().getAttribute('aria-label')).toBe('Start NW');
    expect(button().disabled).toBe(false);
    const toasts = TestBed.inject(ToastService).toasts();
    expect(toasts.map((toast) => [toast.type, toast.message])).toEqual([['error', 'The room has no connection profile']]);
    expect(logged).toHaveBeenCalledWith('Autonomous-room badge action failed', expect.any(Error));
    expect(gets()).toHaveLength(2);
  });

  it('words a refusal with no sentence as what it could not do', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rooms = [room({ id: 'run', runState: 'running' })];
    await start({
      'POST /api/v1/chats/run/autonomous-room?action=pause': () => new Response('', { status: 502 }),
    });

    button().click();
    await advance(0);
    await advance(0);

    expect(TestBed.inject(ToastService).toasts().map((toast) => toast.message)).toEqual(['Failed to pause']);
  });

  it('polls every 5 s only while the socket is down', async () => {
    rooms = [room({ id: 'idl', runState: 'idle' })];
    await start();
    await advance(30_000);
    expect(gets()).toHaveLength(1);

    connected.set(false);
    await advance(0);
    const afterDrop = gets().length;
    await advance(5_000);
    expect(gets()).toHaveLength(afterDrop + 1);
    await advance(5_000);
    expect(gets()).toHaveLength(afterDrop + 2);
  });
});
