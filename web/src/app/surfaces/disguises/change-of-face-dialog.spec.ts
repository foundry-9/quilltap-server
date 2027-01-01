import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { ChangeOfFaceDialog, type ChangeOfFaceSeat } from './change-of-face-dialog';
import { MOUNT, ORLOV, disguisesFetch, ledgerRow, reachable, refusal } from './disguise-fixtures';
import { DisguisesDialog } from './disguises-dialog';


const KIT = { participantId: 'seat-k', characterId: 'of-seat-k', name: 'Kit' };
const MABEL = { participantId: 'seat-m', characterId: 'of-seat-m', name: 'Mabel' };
const COUNT = reachable('d1', { ...ORLOV, origin: { scope: 'character', id: 'of-seat-w', name: 'Wilhelmina' } });
const FENWICK = reachable('d2', { name: 'Miss Fenwick' });

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChangeOfFaceDialog],
  template: `
    @if (open()) {
      <qt-change-of-face-dialog
        chatId="chat1"
        [seat]="seat"
        [otherSeats]="others()"
        [blockedReason]="blocked()"
        (closed)="open.set(false)"
      />
    }
  `,
})
class Host {
  readonly open = signal(true);
  readonly seat: ChangeOfFaceSeat = { participantId: 'seat-w', characterId: 'of-seat-w', name: 'Wilhelmina' };
  readonly others = signal<ChangeOfFaceSeat[]>([KIT]);
  readonly blocked = signal<string | null>(null);
}

const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
const DONE = { hostMessageId: null, impostorOf: [], outfitSkipped: [], mailReleased: 0 };
let server: ReturnType<typeof disguisesFetch>;
let queryClient: QueryClient;
let fixture: ComponentFixture<Host>;
let host: Host;

interface Scene {
  rows?: unknown[];
  disguises?: unknown[];
  answers?: Record<string, unknown>;
  change?: (host: Host) => void;
}

async function show({ rows = [], disguises = [COUNT], answers = {}, change = () => {} }: Scene = {}) {
  server = disguisesFetch({
    'GET /api/v1/chats/chat1?action=disguise-ledger': { data: { rows, portraitUrls: {} } },
    'GET /api/v1/characters/of-seat-w/disguises': { disguises },
    'POST /api/v1/chats/chat1?action=disguise': { data: DONE },
    ...answers,
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient, [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  change(host);
  await until(() => expect(document.body.textContent).not.toContain('Rummaging through the dressing room…'));
  if (rows.length > 0) await until(() => expect(document.querySelector('[data-testid="disguise-dialog"] .qt-disguise-dialog-now .qt-disguise-name, .qt-disguise-dialog-history')).toBeTruthy());
}
async function until(check: () => void) {
  await vi.waitFor(async () => {
    await settle(fixture);
    check();
  });
}
const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const dialog = () => document.querySelector<HTMLElement>('[data-testid="disguise-dialog"]')!;
const words = (element: Element | null = dialog()) => element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const button = (name: string) => [...dialog().querySelectorAll('button')].find((b) => words(b) === name) as HTMLButtonElement;
const face = (name: string) =>
  [...dialog().querySelectorAll<HTMLButtonElement>('.qt-disguise-choice')].find((b) => b.textContent!.includes(name))!;
const box = (label: string) =>
  [...dialog().querySelectorAll('label')].find((l) => words(l).startsWith(label))?.querySelector('input') ?? null;

afterEach(() => {
  clearBody();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a seat as itself', () => {
  it('lists the disguises within reach by shelf, previews one, and puts it on', async () => {
    await show({ disguises: [FENWICK, COUNT], answers: { 'GET /api/v1/characters/of-seat-w/disguises/d1': { letters: [{ id: 'l1' }] } } });
    expect(words(document.querySelector('.qt-dialog-description'))).toBe('Wilhelmina, as themself');
    expect(words()).toContain('Their own face — no disguise at present.');
    expect(words()).toContain('Choose a disguise to see who the room would meet.');
    expect([...dialog().querySelectorAll('.qt-disguise-dialog-shelves [role="group"]')].map((g) => g.getAttribute('aria-label'))).toEqual([
      'Wilhelmina',
      'General',
    ]);
    expect(button('Put It On').disabled).toBe(true);

    await click(face('Count Orlov'));
    expect(face('Count Orlov').getAttribute('aria-pressed')).toBe('true');
    const preview = () => words(dialog().querySelector('[data-testid="disguise-preview"]'));
    await until(() => expect(preview()).toContain('One letter is waiting for them'));
    expect(preview()).toContain('Also known as the Count');
    expect(preview()).toContain('he/him/his · age 54');
    expect(preview()).toContain('Comes dressed inOpera cloak');

    await click(box('Kit')!);
    expect(box('Dress the part')!.checked).toBe(true);
    const refresh = vi.spyOn(queryClient, 'invalidateQueries');
    await click(button('Put It On'));
    await until(() => expect(dialog()).toBeNull());
    expect(server.writes().map((request) => request.body)).toEqual([
      {
        participantId: 'seat-w',
        op: 'put-on',
        disguise: { mountPointId: MOUNT, path: 'Disguises/Count Orlov.md' },
        announce: 'swap',
        knownTo: ['seat-k'],
        dress: true,
      },
    ]);
    expect(toasts.success).toHaveBeenCalledWith('The disguise is on.');
    expect(refresh.mock.calls.map(([filters]) => filters!.queryKey)).toEqual([
      queryKeys.chats.disguiseLedger('chat1'),
      queryKeys.chats.avatarTimeline('chat1'),
      queryKeys.chats.detail('chat1'),
    ]);
  });

  it('hides who is in on it for a reveal, and sends no audience', async () => {
    await show({ disguises: [FENWICK] });
    await click(face('Miss Fenwick'));
    await click(box('Kit')!);
    await click(button('Before their very eyes'));
    expect(words()).not.toContain('Who is in on it?');
    expect(box('Dress the part')).toBeNull();
    await click(button('Put It On'));
    await until(() => expect(server.writes()).toHaveLength(1));
    expect(server.writes()[0].body).toEqual({
      participantId: 'seat-w',
      op: 'put-on',
      disguise: { mountPointId: MOUNT, path: 'Disguises/Miss Fenwick.md' },
      announce: 'reveal',
    });
  });

  it('says what else came of it', async () => {
    await show({
      answers: {
        'POST /api/v1/chats/chat1?action=disguise': {
          data: { ...DONE, impostorOf: ['Olga'], outfitSkipped: ['Opera cloak'], mailReleased: 2 },
        },
      },
    });
    await click(face('Count Orlov'));
    await click(button('Put It On'));
    await until(() => expect(dialog()).toBeNull());
    expect(toasts.warning).toHaveBeenCalledWith('An impostor walks among us: the room will take them for Olga.');
    expect(toasts.info.mock.calls).toEqual([
      ['Not to be found in the wardrobe: Opera cloak.'],
      ['2 letters that were waiting have been delivered.'],
    ]);
  });

  it('words a refusal for a name already in the room, and stays open', async () => {
    await show({
      answers: { 'POST /api/v1/chats/chat1?action=disguise': refusal('taken', 'NAME_IN_ROOM', { name: 'Count Orlov' }) },
    });
    await click(face('Count Orlov'));
    await click(button('Put It On'));
    const said = 'Count Orlov already answers to someone in the room. The Host cannot have two of them about.';
    await until(() => expect(words(dialog().querySelector('[role="alert"]'))).toBe(said));
    expect(toasts.error).toHaveBeenCalledWith(said);
  });

  it('shows why a room still finishing a turn is refused, keeps the choices, and can send them again', async () => {
    const said = 'The room is still finishing a turn. Try again in a moment.';
    let finishing = true;
    await show({
      answers: {
        'POST /api/v1/chats/chat1?action=disguise': () => (finishing ? refusal(said, 'TURN_IN_PROGRESS') : jsonResponse({ data: DONE })),
      },
    });
    await click(face('Count Orlov'));
    await click(box('Kit')!);
    await click(box('Dress the part')!);
    await click(button('Put It On'));
    await until(() => expect(words(dialog().querySelector('[role="alert"]'))).toBe(said));
    expect(toasts.error).toHaveBeenCalledWith(said);
    expect(words()).not.toContain('Waiting for the room to finish speaking…');
    expect(dialog().getAttribute('aria-busy')).not.toBe('true');
    expect(face('Count Orlov').getAttribute('aria-pressed')).toBe('true');
    expect(box('Kit')!.checked).toBe(true);
    expect(box('Dress the part')!.checked).toBe(false);
    expect(button('Put It On').disabled).toBe(false);

    finishing = false;
    await click(button('Put It On'));
    await until(() => expect(dialog()).toBeNull());
    const [first, second] = server.writes().map((request) => request.body);
    expect(second).toEqual(first);
    expect(second).toMatchObject({ op: 'put-on', knownTo: ['seat-k'], dress: false });
  });

  it('is busy while the room finishes speaking', async () => {
    let answer!: (response: Response) => void;
    await show({
      answers: { 'POST /api/v1/chats/chat1?action=disguise': () => new Promise<Response>((resolve) => (answer = resolve)) },
    });
    await click(face('Count Orlov'));
    button('Put It On').click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(words()).toContain('Waiting for the room to finish speaking…');
    });
    expect(dialog().getAttribute('aria-busy')).toBe('true');
    expect(button('Put It On').disabled).toBe(true);
    answer(jsonResponse({ data: DONE }));
    await until(() => expect(dialog()).toBeNull());
  });

  it('will not send a name someone present answers to, and warns of an impostor elsewhere', async () => {
    await show({
      answers: { 'GET /api/v1/characters': { characters: [{ id: 'elsewhere', name: 'The Count' }] } },
    });
    await click(face('Count Orlov'));
    await until(() =>
      expect(words()).toContain('An impostor! The Count goes by this name elsewhere, and the room will take the wearer for them.'),
    );
    expect(button('Put It On').disabled).toBe(false);
    host.others.set([{ ...KIT, name: 'The Count' }]);
    await settle(fixture);
    expect(words(dialog().querySelector('[role="alert"]'))).toBe(
      'The Count is already in the room under that name; the Host will not allow two of them.',
    );
    expect(button('Put It On').disabled).toBe(true);
  });

  it('changes nothing while an autonomous run is running, and says why', async () => {
    const reason = 'The autonomous room is running. Pause it before anyone changes their face.';
    await show({ change: (h) => h.blocked.set(reason) });
    expect(words(dialog().querySelector('[role="status"]'))).toBe(reason);
    await click(face('Count Orlov'));
    expect(button('Put It On').disabled).toBe(true);
  });

  it('searches names and aliases, and says when there is nothing', async () => {
    await show({ disguises: [COUNT, FENWICK] });
    const search = async (term: string) => {
      const field = dialog().querySelector<HTMLInputElement>('[aria-label="Search disguises"]')!;
      field.value = term;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await settle(fixture);
    };
    await search('THE COUNT');
    expect(dialog().querySelectorAll('.qt-disguise-choice')).toHaveLength(1);
    await search('zzz');
    expect(words()).toContain('No disguise answers to that.');
  });

  it('opens the library on the wearer’s shelf', async () => {
    await show({ disguises: [] });
    expect(words()).toContain('Not a single disguise within reach. Make one in the library.');
    const open = vi.spyOn(TestBed.inject(DisguisesDialog), 'open').mockImplementation(() => {});
    await click(button('Manage Disguises…'));
    expect(open).toHaveBeenCalledWith({ characterId: 'of-seat-w', chatId: 'chat1' });
  });
});

describe('a seat in disguise', () => {
  const WORN = { id: 'd1', name: 'Count Orlov' };

  it('shows what it wears now and wore before, and takes it off with its clothes', async () => {
    await show({
      rows: [
        ledgerRow(0, 'seat-w', { id: 'old', name: 'Mrs Brown' }),
        ledgerRow(1, 'seat-w', null),
        ledgerRow(2, 'seat-w', WORN, { outfitEntryBefore: 3, knownTo: ['seat-k'] }),
      ],
    });
    await until(() => expect(words(document.querySelector('.qt-dialog-description'))).toBe('Wilhelmina, presently going about as Count Orlov'));
    expect(words()).toMatch(/Wilhelmina, in disguise since \S+ \d+, 2026/);
    expect(words()).toContain('In on it: Kit');
    expect(words(dialog().querySelector('[aria-label="Earlier disguises in this chat"]'))).toMatch(
      /^Earlier in this chat: ?Mrs Brown — .+ to .+2026$/,
    );
    expect(words(dialog().querySelector('.sr-only'))).toBe('Wilhelmina is disguised as Count Orlov.');
    expect(words(face('Count Orlov'))).toContain('Worn now');
    // Kit is in on it already: ticked, and fixed.
    expect(words(box('Kit')!.closest('label'))).toContain('already knows');
    expect(box('Kit')!.checked).toBe(true);
    expect(box('Kit')!.disabled).toBe(true);

    expect(box('Change back (when taking it off)')!.checked).toBe(true);
    await click(button('Not a word'));
    await click(button('Take It Off'));
    await until(() => expect(server.writes()).toHaveLength(1));
    expect(server.writes()[0].body).toEqual({ participantId: 'seat-w', op: 'take-off', announce: 'none', changeBack: true });
  });

  it('keeps everyone already in on it for a change, unless unticked', async () => {
    await show({
      disguises: [COUNT, FENWICK],
      rows: [ledgerRow(0, 'seat-w', WORN, { knownTo: ['seat-k', 'seat-m'] })],
      change: (h) => h.others.set([KIT, MABEL]),
    });
    await click(face('Count Orlov'));
    expect(button('Change').disabled).toBe(true);
    await click(face('Miss Fenwick'));
    expect(box('Kit')!.checked).toBe(true);
    expect(box('Kit')!.disabled).toBe(false);
    await click(box('Mabel')!);
    expect(box('Mabel')!.checked).toBe(false);
    await click(button('Change'));
    await until(() => expect(server.writes()).toHaveLength(1));
    expect(server.writes()[0].body).toEqual({
      participantId: 'seat-w',
      op: 'change',
      disguise: { mountPointId: MOUNT, path: 'Disguises/Miss Fenwick.md' },
      announce: 'swap',
      knownTo: ['seat-k'],
    });
  });

  it('lets one more in, and refreshes from the file', async () => {
    await show({ rows: [ledgerRow(0, 'seat-w', WORN)], change: (h) => h.others.set([KIT, MABEL]) });
    expect(words()).toContain('Nobody else is in on it.');
    expect(button('Let Them In').disabled).toBe(true);
    expect(button('Let Them In').title).toBe('Tick someone who is not yet in on it');
    await click(box('Mabel')!);
    expect(button('Let Them In').title).toBe('');
    await click(button('Let Them In'));
    await until(() => expect(server.writes()).toHaveLength(1));
    expect(server.writes()[0].body).toEqual({ participantId: 'seat-w', op: 'set-audience', knownTo: ['seat-m'] });
    expect(toasts.success).toHaveBeenCalledWith('They are in on it now.');

    host.open.set(true);
    await until(() => expect(button('Refresh from the File')).toBeTruthy());
    await click(byText('Refresh from the File'));
    await until(() => expect(server.writes()).toHaveLength(2));
    expect(server.writes()[1].body).toEqual({ participantId: 'seat-w', op: 'refresh' });
  });
});
