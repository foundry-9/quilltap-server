import { TestBed } from '@angular/core/testing';

import { QuickHideState } from '../../data/quick-hide';
import { clearBody, settle } from '../../testing/dom';
import type { RouteAnswer } from '../../testing/query-harness';
import { QuickHide } from '../../ui/quick-hide';
import { button, buttons, dialog, mountAurora, text, type } from '../aurora/spec-harness';
import { ConversationsTab } from './conversations-tab';
import { DETAIL, refusal, writes } from './spec-harness';

const chat = (n: number) => ({
  id: `t${n}`,
  title: `Tea ${n}`,
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  scriptoriumStatus: 'none',
  tags: [],
  messages: [],
  summaryExcerpt: `Where tea ${n} stands.`,
  _count: { messages: n, memories: 4 },
});
const pageUrl = (offset: number, search = '') => `GET ${DETAIL}?action=chats&limit=10&offset=${offset}${search ? `&search=${search}` : ''}`;

async function show(routes: Record<string, RouteAnswer>) {
  const bed = await mountAurora(ConversationsTab, { routes, inputs: { characterId: 'c1', characterName: 'Ada' } });
  await bed.until(() => expect(text(bed.element)).not.toContain('Loading'));
  return bed;
}
const titles = () => [...document.querySelectorAll('h3')].map(text);

describe('qt-character-conversations-tab', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('invites a first conversation', async () => {
    const bed = await show({ [pageUrl(0)]: { chats: [], total: 0 } });
    expect(text(bed.element)).toContain('No conversations with Ada yet');
    expect(bed.element.querySelector('a[href="/aurora/c1?action=chat"]')).not.toBeNull();
    expect(button('Refresh Conversation Archive').disabled).toBe(true);
  });

  it('draws each as the chat card, with where things stand', async () => {
    const bed = await show({
      [pageUrl(0)]: { chats: [{ ...chat(1), title: null }], total: 1 },
      'POST /api/v1/chats/t1?action=reextract-memories': { turnCount: 2 },
    });
    expect(titles()).toEqual(['Chat with Ada']);
    expect(text(bed.element.querySelector('qt-chat-card'))).toContain('Where tea 1 stands.');
    button('4 memories — delete and re-extract').click();
    await bed.until(() => button('Rebuild memories', dialog()!).click());
    await bed.until(() => expect(writes(bed).map(({ asked }) => asked)).toEqual(['POST /api/v1/chats/t1?action=reextract-memories']));
  });

  it('searches on the server, from the first page', async () => {
    const bed = await show({
      [pageUrl(0)]: { chats: [chat(1), chat(2)], total: 12 },
      [pageUrl(0, 'boat')]: { chats: [], total: 0 },
    });
    expect(titles()).toEqual(['Tea 1', 'Tea 2']);
    type(document.querySelector<HTMLInputElement>('[aria-label="Search conversations"]')!, 'boat');
    await bed.until(() => expect(text(bed.element)).toContain('No conversations found matching "boat"'));
  });

  it('deletes after asking; emptying the last page shows the one before', async () => {
    let total = 11;
    const bed = await show({
      [pageUrl(0)]: () => ({ chats: Array.from({ length: 10 }, (_, at) => chat(at)), total }),
      [pageUrl(10)]: () => ({ chats: total > 10 ? [chat(10)] : [], total }),
      'DELETE /api/v1/chats/t10': () => ((total = 10), {}),
    });
    [...document.querySelectorAll<HTMLElement>('qt-list-pager button')].at(-1)!.click();
    await bed.until(() => expect(titles()).toEqual(['Tea 10']));
    button('Delete chat').click();
    await bed.until(() => expect(text(dialog())).toContain('Consign this chat to oblivion?'));
    expect(writes(bed)).toEqual([]);
    button('Delete chat', dialog()!).click();
    await bed.until(() => expect(titles()).toHaveLength(10));
    expect(writes(bed).map(({ asked }) => asked)).toEqual(['DELETE /api/v1/chats/t10']);
  });

  it('leaves out a chat quick-hide hides, by its state as well as its tags', async () => {
    const routes = { [pageUrl(0)]: { chats: [{ ...chat(1), conciergeState: 'unmoderated' }, chat(2)], total: 2 } };
    const bed = await mountAurora(ConversationsTab, {
      routes,
      inputs: { characterId: 'c1', characterName: 'Ada' },
      providers: [{ provide: QuickHideState, useExisting: QuickHide }],
    });
    await bed.until(() => expect(titles()).toEqual(['Tea 1', 'Tea 2']));
    TestBed.inject(QuickHide).toggleHideDangerousChats();
    await bed.until(() => expect(titles()).toEqual(['Tea 2']));
    localStorage.clear();
  });

  it('asks for one chat, or all, to be transcribed again', async () => {
    const bed = await show({
      [pageUrl(0)]: { chats: [chat(1)], total: 1 },
      'POST /api/v1/chats/t1?action=render-conversation': {},
      [`POST ${DETAIL}?action=refresh-archive`]: { queued: 1, failed: 0, total: 1 },
    });
    button('Search index: not yet transcribed — click to render and index').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Conversation rendering queued']));
    button('Refresh Conversation Archive').click();
    await bed.until(() => expect(bed.toasts()).toContain('Queued re-render for 1 of 1 conversations'));
  });

  it('says how many conversations could not be queued (L362)', async () => {
    const bed = await show({
      [pageUrl(0)]: { chats: [chat(1), chat(2), chat(3)], total: 3 },
      [`POST ${DETAIL}?action=refresh-archive`]: { queued: 2, failed: 1, total: 3 },
    });
    button('Refresh Conversation Archive').click();
    await bed.until(() => expect(bed.toasts()).toEqual([
      'Queued re-render for 2 of 3 conversations. 1 could not be queued; pray try again presently.',
    ]));
  });

  it('says why the list could not be read, and tries again', async () => {
    let broken = true;
    const bed = await show({ [pageUrl(0)]: () => (broken ? refusal('The shelf is locked', 500) : { chats: [chat(1)], total: 1 }) });
    expect(text(bed.element)).toContain('The shelf is locked');
    broken = false;
    buttons('Try again')[0].click();
    await settle(bed.fixture);
    await bed.until(() => expect(titles()).toEqual(['Tea 1']));
  });
});
