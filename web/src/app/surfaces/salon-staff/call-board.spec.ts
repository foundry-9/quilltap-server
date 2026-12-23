import { ChangeDetectionStrategy, Component, ElementRef, inject } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CALL_BOARD_COLLAPSED_KEY } from '@/lib/ui/salon/call-board';
import type { Message } from '@/lib/ui/salon/types';

import { clearBody } from '../../testing/dom';
import { AutoScroll } from '../salon/auto-scroll';
import { MessageReveal } from '../salon/message-reveal';
import { SALON_PIECE_PROVIDERS } from '../salon/salon-pieces';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, SalonServer, button, connectSession, message, openSalon } from '../salon/testing';
import { Transcript } from '../salon/transcript';
import { CallBoardCell, CallBoardHeader } from './call-board';

/** Every row's cell and header, without the virtual list. */
@Component({
  selector: 'qt-boarded-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CallBoardCell, CallBoardHeader],
  template: `<qt-call-board-header />@for (item of session.renderItems(); track item.id) { <qt-call-board-cell [item]="item" /> }`,
  providers: [...SALON_PROVIDERS, AutoScroll, MessageReveal, ...SALON_PIECE_PROVIDERS],
})
class BoardedSalon {
  readonly session = connectSession();
  readonly reveal = inject(MessageReveal);
  readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    this.reveal.connect({ element: () => this.element, scrollToMessage: () => true });
  }
}

let width = 1200;
/** A viewport of `width`, and what its observer is told of a change. */
const viewport = { getBoundingClientRect: () => ({ width }) } as unknown as HTMLElement;
let resized: Array<(width: number) => void> = [];

const notice = (id: string, content: string, more: Partial<Message> = {}) =>
  message(id, 'ASSISTANT', content, { participantId: null, systemSender: 'host', systemKind: 'add', ...more } as Partial<Message>);

async function open(lines: Message[], answers: Record<string, unknown> = {}) {
  new SalonServer(lines, {}, answers);
  const salon = await openSalon(BoardedSalon);
  salon.session.callBoard.watch(viewport, document.createElement('div'));
  await salon.until(() => expect(salon.element.querySelector('.qt-call-board-header')).not.toBeNull());
  const entries = () => [...salon.element.querySelectorAll<HTMLElement>('.qt-call-board-entry')];
  return { ...salon, entries, header: (id: string) => document.getElementById(`message-${id}`)! };
}

beforeEach(() => {
  width = 1200;
  resized = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly told: ResizeObserverCallback) {
        resized.push((next) => told([{ contentRect: { width: next } } as ResizeObserverEntry], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the Call Board', () => {
  it('has room from 960 pixels up, and keeps its answer while its tab is hidden', async () => {
    const { session } = await open([notice('n-1', 'Welcome.'), message('m-1', 'ASSISTANT', 'Tea?')]);
    const told = resized.at(-1)!;
    expect(session.renderItems().map((item) => item.id)).toEqual(['m-1']);
    told(959);
    expect(session.callBoard.on()).toBe(false);
    expect(session.renderItems().map((item) => item.id)).toEqual(['group:n-1', 'm-1']);
    told(960);
    expect(session.callBoard.on()).toBe(true);
    told(0);
    expect(session.callBoard.on()).toBe(true);
  });

  it('names a stack by the line it precedes, and shows four of more than five until asked', async () => {
    const lines = [1, 2, 3, 4, 5, 6, 7].map((n) => notice(`n-${n}`, `Notice ${n}`));
    const { element, entries, until } = await open([...lines, message('m-1', 'ASSISTANT', 'Tea?'), notice('n-8', 'Last.')]);
    const stack = element.querySelector('[role="group"]')!;
    expect(stack.getAttribute('aria-label')).toBe('Announcements before Percival Quoin’s message');
    expect(element.querySelector('[aria-label="Latest announcements"]')?.textContent).toContain('The Host');
    expect(stack.querySelectorAll('.qt-call-board-entry')).toHaveLength(4);
    button(stack, 'and 3 more').click();
    await until(() => expect(entries()).toHaveLength(8));
    button(stack, 'Show fewer').click();
    await until(() => expect(entries()).toHaveLength(5));
  });

  it('opens one notice at a time, and closes it from its own words', async () => {
    const { header, element, until } = await open([notice('n-1', 'One.'), notice('n-2', 'Two.'), message('m-1', 'ASSISTANT', 'Tea?')]);
    expect(header('n-1').dataset).toMatchObject({ messageId: 'n-1', staff: 'host' });
    header('n-1').click();
    await until(() => expect(header('n-1').getAttribute('aria-expanded')).toBe('true'));
    const region = document.getElementById(header('n-1').getAttribute('aria-controls')!)!;
    expect(region.getAttribute('role')).toBe('region');
    await until(() => expect(region.textContent).toContain('One.'));
    // The words carry neither a second bar nor a second copy of the id.
    expect(element.querySelectorAll('[data-message-id="n-1"]')).toHaveLength(1);
    expect(region.querySelector('.qt-chat-system-bar, .qt-chat-desktop-avatar')).toBeNull();

    header('n-2').click();
    await until(() => expect(header('n-2').getAttribute('aria-expanded')).toBe('true'));
    expect(header('n-1').getAttribute('aria-expanded')).toBe('false');
    button(element, 'Collapse this message').click();
    await until(() => expect(header('n-2').getAttribute('aria-expanded')).toBe('false'));
  });

  it('draws an operator’s run of a tool as its card, not as the JSON it is kept in', async () => {
    const run = message('t-1', 'TOOL', JSON.stringify({ tool: 'rng', success: true, initiatedBy: 'user', operatorName: 'Ada Thimble', private: true, result: 'Rolled a 4.' }), { participantId: null, systemSender: 'prospero', systemKind: 'tool-run' } as Partial<Message>);
    const { header, element, until } = await open([run, message('m-1', 'ASSISTANT', 'Tea?')]);
    header('t-1').click();
    await until(() => expect(element.querySelector('[role="region"] .qt-chat-tool-call')?.textContent).toContain('Success'));
    expect(element.querySelector('[role="region"]')!.textContent).not.toContain('initiatedBy');
  });

  it('closes a notice that has been deleted', async () => {
    const { header, session, until } = await open([notice('n-1', 'One.'), message('m-1', 'ASSISTANT', 'Tea?')]);
    header('n-1').click();
    await until(() => expect(header('n-1').getAttribute('aria-expanded')).toBe('true'));
    session.data.setMessages((rows) => rows.filter((row) => row.id !== 'n-1'));
    await until(() => expect(header('n-1')).toBeNull());
  });

  it('folds to a count of each stack, remembers it, and is shown again from one', async () => {
    const roll = notice('n-2', 'A six.', { systemSender: 'pascal', systemKind: 'custom-tool-error' } as Partial<Message>);
    const { element, until } = await open([notice('n-1', 'One.'), roll, message('m-1', 'ASSISTANT', 'Tea?')]);
    button(element, 'Fold the Call Board away').click();
    const name = '2 announcements before Percival Quoin’s message. Show the Call Board.';
    await until(() => expect(button(element, name).textContent).toBe('2'));
    expect(element.querySelector('h2')).toBeNull();
    expect(localStorage.getItem(CALL_BOARD_COLLAPSED_KEY)).toBe('true');
    button(element, name).click();
    await until(() => expect(element.querySelector('h2')?.textContent).toBe('The Call Board'));
  });

  it('opens a change to a document larger, and the wide view goes with its entry', async () => {
    const change = notice('n-1', 'Edited.\n```diff\n-a\n+b\n```', { systemSender: 'librarian', systemKind: 'edited-by-character' } as Partial<Message>);
    const { header, element, until } = await open([change, message('m-1', 'ASSISTANT', 'Tea?')]);
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
    header('n-1').click();
    await until(() => button(element, 'Open larger').click());
    await until(() => expect(dialog()?.textContent).toContain('Edited.'));
    expect(dialog()!.querySelector('h2')!.textContent).toBe('The Librarian — edited by character');
    button(dialog()!, 'Collapse this message').click();
    await until(() => expect(dialog()).toBeNull());
    header('n-1').click();
    await until(() => expect(header('n-1').getAttribute('aria-expanded')).toBe('true'));
    expect(dialog()).toBeNull();
  });

  it('is shown, its stack in full and the notice open, for a search that finds one', async () => {
    const lines = [1, 2, 3, 4, 5, 6].map((n) => notice(`n-${n}`, `Notice ${n}`));
    const { session, host, until } = await open([...lines, message('m-1', 'ASSISTANT', 'Tea?')]);
    session.callBoard.toggleCollapsed();
    host.reveal.reveal('n-6');
    await until(() => expect(document.getElementById('message-n-6')?.getAttribute('aria-expanded')).toBe('true'));
  });

  it('puts beside a closed notice the names first said in it', async () => {
    const mentions = [{ messageId: 'n-1', characterId: 'c-9', text: 'Inez', card: { name: 'Inez Marrow', aliases: [], facts: [] } }];
    const { element, header, until } = await open([notice('n-1', 'Inez is away.'), message('m-1', 'ASSISTANT', 'Tea?')], {
      [`GET /api/v1/chats/${CHAT_ID}?action=absent-mentions`]: { mentions },
    });
    await until(() => expect(element.querySelector('.qt-call-board-entry-mentions')?.textContent).toContain('Inez Marrow'));
    header('n-1').click();
    await until(() => expect(element.querySelector('.qt-call-board-entry-mentions')).toBeNull());
  });
});

@Component({
  selector: 'qt-transcribed-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Transcript],
  template: `<qt-transcript />`,
  providers: [...SALON_PROVIDERS, AutoScroll, ...SALON_PIECE_PROVIDERS],
})
class TranscribedSalon {
  readonly session = connectSession();
}

describe('the transcript beside it', () => {
  const widePage = () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 1200, height: 600, top: 0, bottom: 600, left: 0, right: 1200 }) as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  };

  it('marks each closed scene where it ended: above the line a notice precedes, below the line, and after the last notice', async () => {
    widePage();
    const lines = [notice('n-1', 'Welcome.'), message('m-1', 'ASSISTANT', 'Tea?'), notice('n-2', 'Farewell.')];
    const closes = lines.map((line, at) => ({ id: `c-${at}`, kind: 'filed', title: `Scene ${at}`, throughMessageId: line.id, throughAt: line.createdAt, removable: false, record: [], filings: [] }));
    new SalonServer(lines, {}, { [`GET /api/v1/chats/${CHAT_ID}?action=scene-closes`]: { closes } });
    const { element, session, until } = await openSalon(TranscribedSalon);
    /** The scenes and the line of a row, in the order they stand. */
    const row = (index: number) =>
      [...element.querySelectorAll(`[data-index="${index}"] [role="separator"], [data-index="${index}"] [data-message-id="m-1"]`)].map((one) => one.getAttribute('aria-label') ?? 'the line');
    await until(() => expect(element.querySelector('.qt-chat-messages')!.className).toContain('qt-chat-messages-with-board'));
    await until(() => expect([row(0), row(1)]).toEqual([['Scene closed: Scene 0', 'the line', 'Scene closed: Scene 1'], ['Scene closed: Scene 2']]));

    // In the column the notices are chips of their own, and each scene stands after them.
    session.callBoard['room'].set(false);
    await until(() => expect([row(0), row(1), row(2)]).toEqual([['Scene closed: Scene 0'], ['the line', 'Scene closed: Scene 1'], ['Scene closed: Scene 2']]));
  });

  it('gives each row the board’s cell first, and the column back when the chat narrows', async () => {
    widePage();
    new SalonServer([notice('n-1', 'Welcome.'), message('m-1', 'ASSISTANT', 'Tea?')]);
    const { element, session, until } = await openSalon(TranscribedSalon);
    await until(() => expect(element.querySelector('.qt-chat-messages')!.className).toContain('qt-chat-messages-with-board'));
    await until(() => expect(element.querySelector('[data-index] .qt-call-board-entry')).not.toBeNull());
    const row = element.querySelector('[data-index="0"]')!;
    expect(row.className).toContain('qt-call-board-row');
    expect([...row.children].map((child) => child.tagName)).toEqual(['QT-CALL-BOARD-CELL', 'DIV']);
    const line = () => element.querySelector('[data-message-id="m-1"]')!;
    const drawn = line();

    session.callBoard['room'].set(false);
    await until(() => expect(element.querySelector('.qt-chat-announcement-group')?.textContent).toContain('The Host'));
    // The line keeps its element, and whatever is being typed in it.
    expect(line()).toBe(drawn);
    expect(element.querySelector('.qt-call-board-cell')).toBeNull();
  });
});
