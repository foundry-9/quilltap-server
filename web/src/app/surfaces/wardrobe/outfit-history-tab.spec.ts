import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { ConfirmFn } from '@/lib/ui/confirm';
import type { OutfitHistoryEntry } from '@/lib/ui/wardrobe/outfit-history';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { OutfitHistoryTab } from './outfit-history-tab';
import { BARE, button, buttons, person, wardrobeFetch } from './wardrobe-fixtures';

// Mirrors `components/wardrobe/__tests__/outfit-history-tab.test.tsx`.

const entry = (index: number, fields: Partial<OutfitHistoryEntry>): OutfitHistoryEntry =>
  ({
    index,
    at: `2026-10-16T1${index}:00:00.000Z`,
    source: 'operator',
    actorCharacterId: null,
    actorName: null,
    actorToolName: null,
    changedBy: 'the operator',
    isCurrent: false,
    summary: `Outfit ${index}`,
    slots: BARE,
    ...fields,
  }) as OutfitHistoryEntry;
const ENTRIES = [
  entry(0, { changedBy: 'chat opened', slots: { ...BARE, top: [{ itemId: 'dress', title: 'Green Dress', archived: false, missing: false }] } }),
  entry(1, { slots: { ...BARE, top: [{ itemId: 'coat', title: 'Greatcoat', archived: true, missing: false }] } }),
  entry(2, { isCurrent: true }),
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutfitHistoryTab],
  template: `
    <qt-outfit-history-tab
      chatId="chat1"
      characterId="c1"
      characterName="Bertie"
      [hasStagedEdits]="dirty()"
      [stagedIndex]="staged()"
      [requestConfirmation]="confirm"
      (staged)="picked($event.index)"
      (unstaged)="unstaged()"
    />
  `,
})
class Host {
  readonly dirty = signal(false);
  readonly staged = signal<number | null>(null);
  readonly confirm = vi.fn<ConfirmFn>(async () => true);
  readonly picked = vi.fn();
  readonly unstaged = vi.fn();
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const { click } = person(() => fixture);
const row = (index: number) => element.querySelector<HTMLElement>(`[data-testid="outfit-history-entry-${index}"]`)!;

async function show(answer: unknown = { currentIndex: 2, entries: ENTRIES }, change: (host: Host) => void = () => {}) {
  vi.stubGlobal('fetch', wardrobeFetch({ 'GET /api/v1/chats/chat1': answer }).fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  ({ fixture, element } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await vi.waitFor(() => expect(element.textContent).not.toContain('Consulting the record…'));
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the outfit history', () => {
  it('is newest first, and offers to wear again every outfit but the one that is on', async () => {
    await show();
    expect([...element.querySelectorAll('li')].map((line) => line.dataset['testid'])).toEqual([
      'outfit-history-entry-2',
      'outfit-history-entry-1',
      'outfit-history-entry-0',
    ]);
    expect(row(2).textContent).toContain('Wearing now');
    expect(row(2).textContent).toContain('Nothing at all.');
    expect(buttons('Wear again', element)).toHaveLength(2);
    expect(row(0).textContent).toContain('· chat opened');
    expect(row(1).textContent).toContain('Greatcoat · archived');
    expect(button('Wear again', row(1)).title).toBe(
      '1 item in this outfit is no longer available and will be left off.',
    );
    expect(button('Wear again', row(0)).title).toBe('Return Bertie to outfit 0');
  });

  it('stages an outfit without asking when nothing else is staged, or only another pick', async () => {
    await show();
    await click(button('Wear again', row(0)));
    fixture.componentInstance.dirty.set(true);
    fixture.componentInstance.staged.set(1);
    await settle(fixture);
    expect(row(1).textContent).toContain('Staged — on at Done');
    await click(button('Wear again', row(0)));
    expect(fixture.componentInstance.picked.mock.calls).toEqual([[0], [0]]);
    expect(fixture.componentInstance.confirm).not.toHaveBeenCalled();
    await click(button('Unstage', row(1)));
    expect(fixture.componentInstance.unstaged).toHaveBeenCalledTimes(1);
  });

  it('asks before giving up other staged edits', async () => {
    await show(undefined, (host) => host.dirty.set(true));
    const { confirm, picked } = fixture.componentInstance;
    confirm.mockResolvedValueOnce(false);
    await click(button('Wear again', row(0)));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Discard the staged changes to Bertie's outfit and stage outfit 0 instead?",
        confirmLabel: 'Discard changes',
      }),
    );
    expect(picked).not.toHaveBeenCalled();
    await click(button('Wear again', row(0)));
    await vi.waitFor(() => expect(picked).toHaveBeenCalledWith(0));
  });

  it('says when nothing is recorded, and when the record cannot be read', async () => {
    await show({ currentIndex: null, entries: [] });
    expect(element.textContent).toContain('No outfits recorded yet. The first change of clothes starts the record.');
    clearBody();
    await show(() => jsonResponse({}, 500));
    expect(element.querySelector('.qt-text-danger')!.textContent).toBeTruthy();
    expect(element.textContent).not.toContain('No outfits recorded yet.');
  });
});
