import { ChangeDetectionStrategy, Component } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StorytellerBid, StorytellerRound } from '@/lib/schemas/storyteller.types';

import { clearBody, pressKey } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, HeldTurn, SalonServer, button, connectSession, openSalon } from '../salon/testing';
import { cardTowards, cardUnder } from './card-sorter';
import { StorytellerBoard } from './storyteller-board';

@Component({
  selector: 'qt-storied-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StorytellerBoard],
  template: `<qt-storyteller-board />`,
  providers: SALON_PROVIDERS,
})
class StoriedSalon {
  readonly session = connectSession();
}

const bid = (id: string, characterName: string, more: Partial<StorytellerBid> = {}): StorytellerBid =>
  ({ participantId: id, characterId: `c-${id}`, characterName, status: 'bid', tier: 'simple', tierRaised: false, tools: [], plan: `${characterName} would speak.`, talkativeness: 0.5, silent: false, ...more }) as StorytellerBid;
const roundOf = (bids: StorytellerBid[], more: Partial<StorytellerRound> = {}): StorytellerRound =>
  ({ id: 'r-1', chatId: CHAT_ID, status: 'open', bids, ...more }) as unknown as StorytellerRound;

const ROUND = `GET /api/v1/chats/${CHAT_ID}?action=storyteller-round`;
const RUN = `/api/v1/chats/${CHAT_ID}?action=storyteller-run`;
const BIDS = [bid('p', 'Percival Quoin'), bid('i', 'Inez Marrow', { tier: 'lookup' }), bid('z', 'Zebedee Crane', { tier: 'destroy' }), bid('q', 'Quiet Quentin', { status: 'kept-quiet', plan: null })];

async function open(round: StorytellerRound | null, answers: Record<string, unknown> = {}) {
  const server = new SalonServer([], { turnMode: 'storyteller' } as object, { [ROUND]: { round }, ...answers });
  const salon = await openSalon(StoriedSalon);
  const tick = (name: string) => salon.element.querySelector<HTMLInputElement>(`[aria-label="Let ${name} go ahead"]`)!;
  const names = () => [...salon.element.querySelectorAll('.qt-storyteller-card-name')].map((name) => name.textContent);
  if (round) await salon.until(() => expect(salon.element.textContent!.trim()).not.toBe(''));
  return { ...salon, server, tick, names };
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the Storyteller’s board', () => {
  it('runs those who are ticked, in the room’s order', async () => {
    const turn = new HeldTurn();
    const { element, server, tick, until } = await open(roundOf(BIDS), { [`POST ${RUN}`]: () => turn.response });
    expect(button(element, 'Run in order').disabled).toBe(true);
    tick('Inez Marrow').click();
    tick('Percival Quoin').click();
    await until(() => expect(button(element, 'All at once').disabled).toBe(false));
    button(element, 'Run in order').click();
    await vi.waitFor(() => expect(server.asked('POST', RUN)[0]?.body).toEqual({ roundId: 'r-1', participantIds: ['p', 'i'], order: 'sequential', keepOrder: false }));
    await until(() => expect(button(element, 'Let it lie').disabled).toBe(true));
    turn.end();
  });

  it('lets a bid to destroy go ahead only alone, and leaves it out of “Select all”', async () => {
    const { element, tick, until } = await open(roundOf(BIDS));
    button(element, 'Select all').click();
    await until(() => expect([tick('Percival Quoin').checked, tick('Inez Marrow').checked, tick('Zebedee Crane').checked]).toEqual([true, true, false]));
    tick('Zebedee Crane').click();
    await until(() => expect([tick('Percival Quoin').checked, tick('Inez Marrow').checked, tick('Zebedee Crane').checked]).toEqual([false, false, true]));
    expect(element.textContent).toContain('This bid means to delete something, and cannot be undone.');
    tick('Percival Quoin').click();
    await until(() => expect(tick('Zebedee Crane').checked).toBe(false));
  });

  it('puts the cards in order from the keyboard, and runs them in it', async () => {
    const turn = new HeldTurn();
    const { element, server, names, until } = await open(roundOf(BIDS.slice(0, 2)), { [`POST ${RUN}`]: () => turn.response });
    const cards = [...element.querySelectorAll<HTMLElement>('.qt-storyteller-card')];
    cards.forEach((card, at) => (card.getBoundingClientRect = () => new DOMRect(at * 200, 0, 180, 80)));
    button(element, 'Select all').click();
    // A card holds a checkbox, so it is no button itself: its handle takes the keys.
    expect(cards[0]!.hasAttribute('role') || cards[0]!.hasAttribute('tabindex')).toBe(false);
    pressKey(' ', button(cards[0]!, 'Move Percival Quoin’s card'), { code: 'Space' });
    await until(() => expect(cards[0]!.className).toContain('qt-storyteller-card-dragging'));
    await new Promise((resolve) => setTimeout(resolve));
    pressKey('ArrowRight', document, { code: 'ArrowRight' });
    pressKey(' ', document, { code: 'Space' });
    await until(() => expect(names()).toEqual(['Inez Marrow', 'Percival Quoin']));
    expect(element.querySelector('[title="Speaks second"]')?.textContent).toBe('2');
    button(element, 'All at once').click();
    await vi.waitFor(() => expect(server.asked('POST', RUN)[0]?.body).toEqual({ roundId: 'r-1', participantIds: ['i', 'p'], order: 'simultaneous', keepOrder: true }));
    turn.end();
  });

  it('does not take a Space on a checkbox for a card picked up', async () => {
    const { element, tick } = await open(roundOf(BIDS));
    pressKey(' ', tick('Percival Quoin'), { code: 'Space' });
    expect(element.querySelector('.qt-storyteller-card-dragging')).toBeNull();
  });

  it('fills a card in as its bid arrives, and asks a quiet seat after all', async () => {
    const { element, session, server, tick, until } = await open(roundOf([bid('p', 'Percival Quoin', { status: 'pending', plan: null }), BIDS[3]!]));
    expect(element.textContent).toContain('1 still considering…');
    session['storyteller']({ kind: 'bid', roundId: 'r-1', bid: BIDS[0]! });
    session['storyteller']({ kind: 'bid', roundId: 'another', bid: bid('x', 'Nobody') });
    await until(() => expect(tick('Percival Quoin')).not.toBeNull());
    expect(element.textContent).not.toContain('Nobody');
    button(element, 'Ask anyway').click();
    await vi.waitFor(() => expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=storyteller-ask`)[0]?.body).toEqual({ roundId: 'r-1', participantId: 'q' }));
  });

  it('says why a round would not close, and folds to a line once one has', async () => {
    const lie = `POST /api/v1/chats/${CHAT_ID}?action=storyteller-lie`;
    const { element, server, toasts, until } = await open(roundOf(BIDS), { [lie]: () => jsonResponse({ error: 'It is running.' }, 409) });
    button(element, 'Let it lie').click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('It is running.'));
    server.answers[lie] = { closed: true };
    server.answers[ROUND] = { round: roundOf([], { status: 'closed', closedReason: 'let-lie' } as Partial<StorytellerRound>) };
    await until(() => button(element, 'Let it lie').click());
    await until(() => expect(element.querySelector('[role="status"]')?.textContent).toContain('The last round was let lie.'));
  });

  it('is not there before the first round', async () => {
    const { element } = await open(null);
    expect(element.querySelector('section, [role="status"]')).toBeNull();
  });
});

describe('where a card goes', () => {
  // Two rows of two; the last cannot move.
  const rects = [new DOMRect(0, 0, 100, 50), new DOMRect(110, 0, 100, 50), new DOMRect(0, 60, 100, 50), new DOMRect(110, 60, 100, 50)];
  const movable = [true, true, true, false];

  it('is the place of the nearest one that can move', () => {
    expect(cardUnder(rects, movable, 0, { x: 100, y: 5 })).toBe(1);
    expect(cardUnder(rects, movable, 0, { x: 0, y: 10 })).toBe(0);
    expect(cardUnder(rects, movable, 0, { x: 110, y: 60 })).not.toBe(3);
  });

  it('is the next one the way the arrow points', () => {
    expect(cardTowards(rects, movable, 0, 'ArrowRight')).toBe(1);
    expect(cardTowards(rects, movable, 0, 'ArrowDown')).toBe(2);
    // The one below cannot move: the nearest to the right is above.
    expect(cardTowards(rects, movable, 2, 'ArrowRight')).toBe(1);
    expect(cardTowards(rects, movable, 0, 'ArrowLeft')).toBeNull();
  });
});
