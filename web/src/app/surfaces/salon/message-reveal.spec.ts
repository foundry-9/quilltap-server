import { ChangeDetectionStrategy, Component, ElementRef, inject } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConversationSearchSource } from '@/lib/chat/conversation-search';
import { CONVERSATION_SEARCH_HIGHLIGHT } from '@/lib/ui/salon/search-highlight';

import { clearBody } from '../../testing/dom';
import { PageToolbar } from '../../workspace/tab-toolbar';
import { MessageReveal } from './message-reveal';
import { SALON_PIECE_PROVIDERS } from './salon-pieces';
import { SALON_PROVIDERS } from './salon-session';
import { SalonServer, connectSession, message, openSalon } from './testing';

let source: ConversationSearchSource | null = null;
const toolbar = { setConversationSearch: (next: ConversationSearchSource | null) => (source = next) };

/** A transcript with one row on screen, whatever else the chat holds. */
@Component({
  selector: 'qt-searched-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p>The initial <em>fine</em> plan</p>`,
  providers: [...SALON_PROVIDERS, MessageReveal, ...SALON_PIECE_PROVIDERS, { provide: PageToolbar, useValue: toolbar }],
})
class SearchedSalon {
  readonly session = connectSession();
  readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    inject(MessageReveal).connect({ element: () => this.element, scrollToMessage: () => true });
  }
}

let registry: Map<string, Set<Range>>;
const painted = () => [...(registry.get(CONVERSATION_SEARCH_HIGHLIGHT) ?? [])].map((range) => range.toString());

beforeEach(() => {
  registry = new Map();
  vi.stubGlobal('CSS', { highlights: registry, escape: (text: string) => text });
  vi.stubGlobal('Highlight', class extends Set<Range> {});
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the search inside a chat', () => {
  const plan = message('m-1', 'ASSISTANT', 'The initial *fine* plan');

  it('paints the words of a query typed with its marks, and takes the paint away', async () => {
    new SalonServer([plan]);
    const { session, until } = await openSalon(SearchedSalon);
    await until(() => expect(session.renderMessages()).toHaveLength(1));

    source!.setHighlight('__init__');
    await until(() => expect(painted()).toEqual(['init']));
    source!.setHighlight('*fine*');
    await until(() => expect(painted()).toEqual(['fine']));
    source!.setHighlight(null);
    await until(() => expect(painted()).toEqual([]));
  });

  it('leaves the looser words unpainted when a message off the screen holds the query as typed', async () => {
    new SalonServer([plan, message('m-2', 'ASSISTANT', 'Call `__init__` first')]);
    const { session, until } = await openSalon(SearchedSalon);
    await until(() => expect(session.renderMessages()).toHaveLength(2));

    source!.setHighlight('plan');
    await until(() => expect(painted()).toEqual(['plan']));
    source!.setHighlight('__init__');
    await until(() => expect(painted()).toEqual([]));
    expect(source!.search('__init__', 5).matches.map((match) => match.messageId)).toEqual(['m-2']);
  });
});
