import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { appConfig } from '../app.config';
import { QuickHideState } from '../data/quick-hide';
import { ChatVisibility } from '../surfaces/salon-list/chat-visibility';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { QuickHideDoor } from '../workspace/doors';
import { QuickHide } from './quick-hide';
import { HIDES_BY_TAGS } from './quick-hide-rule';

const TAGS = {
  tags: [
    { id: 't-secret', name: 'Secrets', quickHide: true },
    { id: 't-plain', name: 'Plain', quickHide: false },
  ],
};
const TAGS_KEY = 'quilltap.quickHide.activeTags';

function start(tags: object = TAGS) {
  const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/system/unlock': { state: 'resolved' }, 'GET /api/v1/tags': tags });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [provideZonelessChangeDetection()]);
  return { state: TestBed.inject(QuickHide), requests };
}

/** Wait for the tag list and the effects behind it. */
const until = (check: () => void) =>
  vi.waitFor(() => {
    TestBed.tick();
    check();
  });

afterEach(() => {
  TestBed.resetTestingModule();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('QuickHide', () => {
  it('offers the tags marked for it', async () => {
    const { state } = start();
    await until(() => expect(state.quickHideTags()).toEqual([{ id: 't-secret', name: 'Secrets' }]));
  });

  it('hides nothing at first', () => {
    const { state } = start();
    expect(state.shouldHideChat({ characterTags: ['t-secret'], conciergeState: 'unmoderated' })).toBe(false);
    expect(state.hasAnyHidden()).toBe(false);
  });

  it('hides a chat by the tags of its characters', async () => {
    const { state } = start();
    state.toggleTag('t-secret');
    expect(state.shouldHideChat({ characterTags: [null, 't-secret'] })).toBe(true);
    expect(state.shouldHideByIds(['t-plain'])).toBe(false);
    expect(state.hasAnyHidden()).toBe(true);
    state.toggleTag('t-secret');
    expect(state.shouldHideByIds(['t-secret'])).toBe(false);
  });

  it('“Dangerous Chats” hides what takes the uncensored route, and nothing else', () => {
    const { state } = start();
    state.toggleHideDangerousChats();
    expect((['moderated', 'unmoderated', 'locked'] as const).map((conciergeState) => state.shouldHideChat({ conciergeState }))).toEqual([false, true, false]);
  });

  it('counts showing autonomous rooms as hiding nothing', () => {
    const { state } = start();
    state.toggleIncludeAutonomousRooms();
    expect(state.includeAutonomousRooms()).toBe(true);
    expect(state.hasAnyHidden()).toBe(false);
  });

  it('finds what React left in the browser, and leaves the same for it', async () => {
    localStorage.setItem(TAGS_KEY, '["t-secret"]');
    localStorage.setItem('quilltap.quickHide.hideSalonImages', 'true');
    const { state } = start();
    expect(state.shouldHideByIds(['t-secret'])).toBe(true);
    expect(state.hideSalonImages()).toBe(true);
    state.toggleHideDangerousChats();
    await until(() => expect(localStorage.getItem('quilltap.quickHide.hideDangerous')).toBe('true'));
    expect(localStorage.getItem(TAGS_KEY)).toBe('["t-secret"]');
  });

  it('lets go of a tag that is no longer on the menu', async () => {
    localStorage.setItem(TAGS_KEY, '["t-secret","t-plain"]');
    const { state } = start();
    await until(() => expect([...state.hiddenTagIds()]).toEqual(['t-secret']));
  });

  it('keeps the choices when the tags cannot be read', async () => {
    localStorage.setItem(TAGS_KEY, '["t-secret"]');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { state, requests } = start(new Response('{}', { status: 500 }));
    await until(() => expect(requests.some((r) => r.url === '/api/v1/tags')).toBe(true));
    await until(() => expect(state.loading()).toBe(false));
    expect(state.shouldHideByIds(['t-secret'])).toBe(true);
  });

  it('is one state behind every door the app has for it', () => {
    const { fetchImpl } = routedFetch({});
    vi.stubGlobal('fetch', fetchImpl);
    TestBed.configureTestingModule({ providers: appConfig.providers });
    const state = TestBed.inject(QuickHide);
    expect(TestBed.inject(QuickHideState)).toBe(state);
    expect(TestBed.inject(ChatVisibility)).toBe(state);
    expect(TestBed.inject(QuickHideDoor)).toBe(state);
    state.toggleTag('t-secret');
    expect(TestBed.inject(HIDES_BY_TAGS)(['t-secret'])).toBe(true);
  });
});
