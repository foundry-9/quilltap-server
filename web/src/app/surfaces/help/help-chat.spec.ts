import { TestBed } from '@angular/core/testing';

import { clearBody } from '../../testing/dom';
import { HelpChat } from './help-chat';
import { HelpState } from './help-state';
import { ADA, BASIL, configureHelp, seen, server } from './testing';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  clearBody();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function helpChat(): HelpState {
  configureHelp();
  return TestBed.inject(HelpState);
}

describe('Help, for the whole app', () => {
  it('says who can answer, and is not eligible when nobody can', async () => {
    server();
    const help = helpChat();
    expect(help.eligibilityLoading()).toBe(true);
    expect(help.isEligible()).toBe(false);
    await seen(() => expect(help.isEligible()).toBe(true));
    expect(help.eligibilityLoading()).toBe(false);
    clearBody();

    server({ 'GET /api/v1/help-chats?action=eligibility': { characters: [{ ...ADA, hasToolCapableProfile: false }] } });
    const nobody = helpChat();
    await seen(() => expect(nobody.eligibilityLoading()).toBe(false));
    expect(nobody.isEligible()).toBe(false);
  });

  it('chooses the first character, and keeps the choice made', async () => {
    server();
    const help = helpChat();
    await seen(() => expect(help.selectedCharacterIds()).toEqual([ADA.id]));
    help.toggleCharacter(BASIL.id);
    help.toggleCharacter(ADA.id);
    TestBed.tick();
    expect(JSON.parse(localStorage.getItem('quilltap:help-chat-selected-characters')!)).toEqual([BASIL.id]);
    clearBody();

    server();
    expect(helpChat().selectedCharacterIds()).toEqual([BASIL.id]);
  });

  it('opens at the page asked for, and a page asked for twice is a new request', () => {
    server();
    const help = helpChat();
    help.openHelpTopic('api-keys-settings');
    expect(help.isOpen()).toBe(true);
    const first = help.topicRequest()!;
    expect(first.slug).toBe('api-keys-settings');
    help.openHelpTopic('api-keys-settings');
    expect(help.topicRequest()).toMatchObject({ slug: 'api-keys-settings' });
    expect(help.topicRequest()!.nonce).not.toBe(first.nonce);

    help.close();
    expect(help.topicRequest()).toBeNull();
    help.openHelpTopic('themes');
    help.openHelpChat();
    expect(help.topicRequest()).toBeNull();
  });

  it('keeps the conversation of a dialog already open, and opens a closed one on its launcher', () => {
    server();
    const help = helpChat();
    help.openHelpChat();
    help.currentChatId.set('chat-1');
    help.openHelpTopic('themes');
    expect(help.currentChatId()).toBe('chat-1');
    help.close();
    help.openHelpTopic('themes');
    expect(help.currentChatId()).toBeNull();
  });

  it('tells an open conversation, once, when its reader changes page', async () => {
    const update = 'PATCH /api/v1/help-chats/chat-1?action=update-context';
    const { to } = server({ [update]: {} });
    const help = helpChat();
    help.reportWorkspacePageUrl('/aurora');
    TestBed.tick();
    expect(help.currentPageUrl()).toBe('/aurora');
    expect(to(update)).toHaveLength(0);

    help.openHelpChat();
    help.currentChatId.set('chat-1');
    help.reportWorkspacePageUrl('/settings');
    TestBed.tick();
    help.reportWorkspacePageUrl('/settings');
    TestBed.tick();
    expect(to(update).map((one) => one.body)).toEqual([{ pageUrl: '/settings' }]);

    help.reportWorkspacePageUrl(null);
    expect(help.currentPageUrl()).toBe(location.pathname);
  });

  it('draws the dialog when it is first asked for, and only one', async () => {
    server();
    configureHelp();
    const help = TestBed.inject(HelpChat);
    help.openHelpChat();
    help.openHelpTopic('settings');
    await seen(() => expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1));
  });
});
