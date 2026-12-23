import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { queryKeys } from '@/lib/query/keys';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { EditEnclaveModal } from './edit-enclave-modal';

const ROOM = 'GET /api/v1/chats/room-1/autonomous-room';
const SAVE = 'POST /api/v1/chats/room-1/autonomous-room?action=update-settings';

const status = (turns: number | null) => ({
  scheduleCron: '0 4 * * *',
  scheduleFreshnessWindowMs: 7_200_000,
  budgetMaxTurns: turns,
  budgetMaxTokens: null,
  budgetMaxWallClockMs: 1_800_000,
  budgetEstimatedSpendCapUSD: null,
  budgetExcludeCacheHits: null,
  runVisibility: 'open',
  runDestructiveToolsAllowed: 1,
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EditEnclaveModal],
  template: `
    <qt-edit-enclave-modal [open]="open()" chatId="room-1" [currentTitle]="title()" (closed)="open.set(false)" (saved)="title.set($event)" />
  `,
})
class Host {
  readonly open = signal(true);
  readonly title = signal('The Lamp Room');
}

async function openRoom(routes: Record<string, RouteAnswer> = {}) {
  const queryClient = createTestQueryClient();
  const { fetchImpl, requests } = routedFetch({ [ROOM]: status(10), 'GET /api/v1/settings/chat': {}, [SAVE]: {}, ...routes });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(queryClient);
  const { fixture } = mount(Host);
  const refresh = () => settle(fixture);
  await vi.waitFor(async () => {
    await refresh();
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Loading enclave settings…');
  });
  return { queryClient, requests, refresh, host: fixture.componentInstance };
}

const box = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
const save = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save Changes')!;
const type = (id: string, text: string) => {
  box(id).value = text;
  box(id).dispatchEvent(new Event('input'));
};

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('qt-edit-enclave-modal', () => {
  it('shows the room in hours and minutes', async () => {
    await openRoom();
    expect(box('edit-enclave-title').value).toBe('The Lamp Room');
    expect(box('autonomous-cron').value).toBe('0 4 * * *');
    expect(box('autonomous-freshness').value).toBe('2');
    expect(box('autonomous-budget-wall').value).toBe('30');
    // Absent means the cache hits are left out of the count.
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  });

  it('keeps typed edits when a running room is read again (#302)', async () => {
    const { queryClient, refresh } = await openRoom();
    type('autonomous-budget-turns', '42');
    await refresh();
    queryClient.setQueryData(queryKeys.chats.autonomousRoom('room-1'), status(11));
    await refresh();
    expect(box('autonomous-budget-turns').value).toBe('42');
  });

  it('saves in milliseconds, says so, hands back the title and closes', async () => {
    const { requests, refresh, host } = await openRoom();
    type('edit-enclave-title', '  The Long Gallery ');
    type('autonomous-budget-wall', '');
    await refresh();
    save().click();
    await vi.waitFor(() => expect(host.open()).toBe(false));
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({
      title: 'The Long Gallery',
      scheduleCron: '0 4 * * *',
      scheduleFreshnessWindowMs: 7_200_000,
      budgetMaxTurns: 10,
      budgetMaxTokens: null,
      budgetMaxWallClockMs: null,
      budgetEstimatedSpendCapUSD: null,
      runVisibility: 'open',
      runDestructiveToolsAllowed: true,
      budgetExcludeCacheHits: true,
    });
    expect(host.title()).toBe('The Long Gallery');
    expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toEqual(['Enclave updated']);
  });

  it('will not save without a title', async () => {
    const { refresh } = await openRoom();
    type('edit-enclave-title', '   ');
    await refresh();
    expect(save().disabled).toBe(true);
  });

  it('stays open and says why when the save is refused', async () => {
    const { refresh, host } = await openRoom({ [SAVE]: () => Response.json({ error: 'That schedule cannot be read.' }, { status: 400 }) });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    save().click();
    await vi.waitFor(() => expect(TestBed.inject(ToastService).toasts()[0]?.message).toBe('That schedule cannot be read.'));
    quiet.mockRestore();
    await refresh();
    expect(host.open()).toBe(true);
  });

  it('says it could not read the room', async () => {
    const { refresh } = await openRoom({ [ROOM]: () => new Response(null, { status: 500 }) });
    await vi.waitFor(async () => {
      await refresh();
      expect(document.querySelector('.qt-alert-error')?.textContent).toBe('Could not load this enclave’s settings.');
    });
    expect(save().disabled).toBe(true);
  });
});
