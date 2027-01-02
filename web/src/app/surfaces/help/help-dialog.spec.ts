import { TestBed } from '@angular/core/testing';

import { RealtimeService } from '../../data/realtime.service';
import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { HelpDialog } from './help-dialog';
import { HelpState } from './help-state';
import { ADA, buttonNamed, configureHelp, done, heldReply, mountHelp, reply, seen, server, type, type Answer } from './testing';

const CREATE = 'POST /api/v1/help-chats';
const READ = 'GET /api/v1/help-chats/chat-1/messages';
const SEND = 'POST /api/v1/help-chats/chat-1/messages';
const CHAT = 'GET /api/v1/help-chats/chat-1';
const PEOPLE = { chat: { id: 'chat-1', participants: [{ id: 'p-1', character: { id: ADA.id, name: ADA.name, avatarUrl: null } }] } };

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  sessionStorage.setItem('quilltap:help-tab', 'ask');
});
afterEach(() => {
  clearBody();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openDialog(routes: Record<string, Answer> = {}) {
  const answering = server({ [CHAT]: PEOPLE, ...routes });
  const { openTab } = configureHelp();
  const help = TestBed.inject(HelpState);
  const { fixture } = await mountHelp(HelpDialog);
  help.openHelpChat();
  await seen(() => expect(help.isEligible()).toBe(true));
  await fixture.whenStable();
  return { ...answering, help, openTab, fixture };
}

const box = (): HTMLTextAreaElement => {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  if (!field) throw new Error('No composer');
  return field;
};
const askTab = () => document.getElementById('help-panel-ask')!;
const words = (selector: string) => [...document.querySelectorAll(selector)].map((element) => element.textContent?.replace(/\s+/g, ' ').trim());
async function ask(question: string): Promise<void> {
  await seen(() => expect(box().disabled).toBe(false));
  type(box(), question);
  await seen(() => expect(buttonNamed('Send').disabled).toBe(false));
  buttonNamed('Send').click();
}

describe('the Help dialog', () => {
  it('is two tabs, remembers the one in front, and goes to the Guide for a page asked for, twice if need be', async () => {
    const { help, fixture } = await openDialog();
    const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((one) => one.textContent?.trim() === name)!;
    expect(document.querySelector('[role="tablist"]')!.getAttribute('aria-label')).toBe('Help tabs');
    expect(tab('Ask').getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('help-panel-guide')!.hidden).toBe(true);

    type(box(), 'Where do keys go?');
    for (let time = 0; time < 2; time++) {
      help.openHelpTopic('settings');
      await fixture.whenStable();
      expect(tab('Guide').getAttribute('aria-selected')).toBe('true');
      expect(askTab().hidden).toBe(true);
      expect(sessionStorage.getItem('quilltap:help-tab')).toBe('guide');
      tab('Ask').click();
      await fixture.whenStable();
      expect(tab('Ask').getAttribute('aria-selected')).toBe('true');
    }
    expect(box().value).toBe('Where do keys go?');
  });

  it('keeps an unsent question when it is closed and opened again (#616)', async () => {
    const { help, fixture } = await openDialog();
    type(box(), 'How do I add a theme?');
    help.close();
    await fixture.whenStable();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    help.openHelpChat();
    await seen(() => expect(box().value).toBe('How do I add a theme?'));
  });

  it('starts a conversation with the characters chosen, about the page in front, and shows it', async () => {
    const lines: object[] = [{ id: 's', type: 'message', role: 'SYSTEM', content: 'Help chat initiated' }, { id: 'e', type: 'context-summary', context: 'x' }];
    const { to, help } = await openDialog({
      [CREATE]: PEOPLE,
      [READ]: () => ({ messages: lines }),
      [SEND]: () => {
        lines.push({ id: 'u1', role: 'USER', content: 'Where are the themes?' }, { id: 'a0', role: 'ASSISTANT', content: '  ' }, { id: 'a1', role: 'ASSISTANT', content: 'Under **Studio**.', participantId: 'p-1' });
        return reply({ kind: 'content', text: 'Under' }, done('a1'));
      },
    });
    help.reportWorkspacePageUrl('/salon');
    await ask('Where are the themes?');
    await seen(() => expect(words('.qt-help-msg-assistant')).toEqual(['AdaUnder Studio.']));
    expect(words('.qt-help-msg-user')).toEqual(['Where are the themes?']);
    expect(to(CREATE)[0].body).toEqual({ characterIds: [ADA.id], pageUrl: '/salon' });
    expect(box().value).toBe('');
    // The caret is ready for the next question.
    await seen(() => expect(document.activeElement).toBe(box()));

    buttonNamed('New help chat').click();
    await seen(() => expect(help.currentChatId()).toBeNull());
  });

  it('gives the question back, above what was typed since, when the conversation cannot be started', async () => {
    let refuse!: (response: Response) => void;
    await openDialog({ [CREATE]: () => new Promise<Response>((resolve) => (refuse = resolve)) });
    await ask('How do I export?');
    await seen(() => expect(box().value).toBe(''));
    type(box(), 'And import?');
    refuse(new Response(JSON.stringify({ error: 'Boom from server' }), { status: 500 }));
    await seen(() => expect(words('[role="alert"]')).toEqual(['Boom from server']));
    await seen(() => expect(box().value).toBe('How do I export?\nAnd import?'));
  });

  it('gives a returned question back once, and not over a newer one', async () => {
    const past = { id: 'chat-1', title: 'An older one', messageCount: 1 };
    await openDialog({
      'GET /api/v1/help-chats': { chats: [past] },
      [CREATE]: () => new Response(JSON.stringify({ error: 'Boom' }), { status: 500 }),
      [READ]: { messages: [] },
    });
    await ask('How do I export?');
    await seen(() => expect(box().value).toBe('How do I export?'));
    type(box(), 'How do I import?');
    (await seen(() => buttonNamed('An older one'))).click();
    (await seen(() => buttonNamed('New help chat'))).click();
    await seen(() => buttonNamed('An older one'));
    expect(box().value).toBe('How do I import?');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('gives a question back when the server never took it, and leaves one it has in the conversation', async () => {
    const lines: object[] = [{ id: 'u0', role: 'USER', content: 'Again?' }];
    const { table, help } = await openDialog({
      [READ]: () => ({ messages: lines }),
      [SEND]: () => new Response(JSON.stringify({ error: 'Not now' }), { status: 503 }),
    });
    help.currentChatId.set('chat-1');
    await seen(() => expect(words('.qt-help-msg-user')).toEqual(['Again?']));
    // The same words were asked before: that one does not count as this one.
    await ask('Again?');
    await seen(() => expect(box().value).toBe('Again?'));
    expect(words('.qt-help-msg-user')).toEqual(['Again?']);
    expect(words('.qt-help-error')).toEqual(['Not now']);

    table[SEND] = () => {
      lines.push({ id: 'u1', role: 'USER', content: 'Again?' });
      return reply({ kind: 'error', message: 'The model declined', errorType: 'processing_error', details: '' });
    };
    buttonNamed('Send').click();
    await seen(() => expect(words('.qt-help-error')).toEqual(['The model declined']));
    await seen(() => expect(words('.qt-help-msg-user')).toEqual(['Again?', 'Again?']));
    expect(box().value).toBe('');
  });

  it('says a conversation could not be read, rather than nothing', async () => {
    const { help } = await openDialog({ [READ]: () => new Response(JSON.stringify({ error: 'The shelf is stuck' }), { status: 500 }) });
    help.currentChatId.set('chat-1');
    await seen(() => expect(words('[role="alert"]')).toEqual(['The shelf is stuck']));
  });

  it('ends a reply when its conversation is left (#303), with the pages it pointed to', async () => {
    const held = heldReply();
    const past = { id: 'chat-2', title: '', messageCount: 0 };
    const { help } = await openDialog({
      [READ]: { messages: [] },
      [SEND]: () => held.response,
      'GET /api/v1/help-chats': { chats: [past] },
      'GET /api/v1/help-chats/chat-2/messages': { messages: [] },
      'GET /api/v1/help-chats/chat-2': { chat: { participants: [] } },
    });
    help.currentChatId.set('chat-1');
    await ask('Hello?');
    held.frame({ kind: 'toolResult', index: 0, name: 'help_navigate', success: true, result: { url: '/aurora' } });
    held.frame({ kind: 'content', text: 'Half an answer' });
    await seen(() => expect(words('.qt-help-msg-assistant')).toEqual(['Half an answer']));
    expect(box().disabled).toBe(true);

    buttonNamed('New help chat').click();
    (await seen(() => buttonNamed('Untitled'))).click();
    await seen(() => expect(askTab().textContent).toContain('Ask a question to get started'));
    // The conversation is still being read for a moment after it is on show.
    await seen(() => expect(box().disabled).toBe(false));
    expect(document.querySelector('.qt-help-nav-button')).toBeNull();
  });

  it('shows a reply being written when a conversation is opened mid-run, and the reply when it ends', async () => {
    const hints: Array<() => void> = [];
    vi.spyOn(RealtimeService.prototype, 'onTopic').mockImplementation((topic, onChange) => {
      if (topic === 'chatRuns') hints.push(onChange);
    });
    const question = { id: 'm-1', role: 'USER', content: 'Where are the keys?' };
    const { help, table } = await openDialog({ [READ]: { messages: [question], runOpen: true } });
    help.currentChatId.set('chat-1');
    await seen(() => buttonNamed('Stop'));
    expect(box().disabled).toBe(true);
    expect(words('.qt-help-msg-assistant')).toEqual(['Thinking...']);
    table[READ] = { messages: [question, { id: 'm-2', role: 'ASSISTANT', content: 'In Settings.', participantId: 'p-1' }], runOpen: false };
    for (const hint of hints) hint();
    await seen(() => expect(words('.qt-help-msg-assistant')[0]).toContain('In Settings.'));
    buttonNamed('Send');
    await seen(() => expect(box().disabled).toBe(false));
  });

  it('reads the conversation on show again when everything changed, but not under a reply of its own', async () => {
    const hints: Array<() => void> = [];
    vi.spyOn(RealtimeService.prototype, 'onTopic').mockImplementation((topic, onChange) => {
      if (topic === 'all') hints.push(onChange);
    });
    const held = heldReply();
    const { help, table, to } = await openDialog({
      [READ]: { messages: [{ id: 'm-1', role: 'ASSISTANT', content: 'In Settings.', participantId: 'p-1' }] },
      [SEND]: () => held.response,
    });
    help.currentChatId.set('chat-1');
    await seen(() => expect(words('.qt-help-msg-assistant')[0]).toContain('In Settings.'));

    table[READ] = { messages: [{ id: 'm-0', role: 'ASSISTANT', content: 'In the restored backup.', participantId: 'p-1' }] };
    for (const hint of hints) hint();
    await seen(() => expect(words('.qt-help-msg-assistant')[0]).toContain('In the restored backup.'));
    await seen(() => expect(box().disabled).toBe(false));

    await ask('Hello?');
    await seen(() => expect(to(SEND)).toHaveLength(1));
    const reads = to(READ).length;
    for (const hint of hints) hint();
    expect(to(READ)).toHaveLength(reads);
    held.close();
  });

  it('stops a reply it found being written, through the server', async () => {
    const STOP = 'POST /api/v1/help-chats/chat-1?action=stop-turn';
    const { help, table, to } = await openDialog({ [READ]: { messages: [], runOpen: true } });
    table[STOP] = () => {
      table[READ] = { messages: [], runOpen: false };
      return { stopped: 1, settled: true };
    };
    help.currentChatId.set('chat-1');
    (await seen(() => buttonNamed('Stop'))).click();
    await seen(() => buttonNamed('Send'));
    expect(to(STOP)).toHaveLength(1);
  });

  it('leaves the caret with somebody typing elsewhere when a reply ends', async () => {
    const held = heldReply();
    const { help } = await openDialog({ [READ]: { messages: [] }, [SEND]: () => held.response });
    help.currentChatId.set('chat-1');
    await ask('Hello?');
    const elsewhere = document.body.appendChild(document.createElement('input'));
    elsewhere.focus();
    held.close();
    await seen(() => expect(box().disabled).toBe(false));
    expect(document.activeElement).toBe(elsewhere);
  });

  it('says when the past conversations could not be read, and reads them again on Retry', async () => {
    let shut = true;
    const past = { id: 'chat-1', title: 'An older one', messageCount: 1 };
    await openDialog({
      'GET /api/v1/help-chats': () => (shut ? jsonResponse({ error: 'The ledger is shut.' }, 500) : { chats: [past] }),
    });
    await seen(() => expect(words('.qt-alert-error p')).toEqual(['The ledger is shut.']));
    expect(document.querySelector('.qt-help-past-chat')).toBeNull();

    shut = false;
    buttonNamed('Retry').click();
    await seen(() => expect(words('.qt-help-past-chat')).toEqual(['An older one 1']));
    expect(document.querySelector('.qt-alert-error')).toBeNull();
  });

  it('asks before it deletes a past conversation, and keeps it on Cancel (#708)', async () => {
    let chats = [{ id: 'old-1', title: 'Exporting a story', messageCount: 4 }];
    const remove = 'DELETE /api/v1/help-chats/old-1';
    const { to } = await openDialog({
      'GET /api/v1/help-chats': () => ({ chats }),
      [remove]: () => {
        chats = [];
        return {};
      },
    });
    const toggle = await seen(() => buttonNamed('Delete conversation Exporting a story'));
    toggle.click();
    const sure = await seen(() => {
      const popover = document.querySelector('[role="alertdialog"]');
      if (!popover) throw new Error('No question');
      return popover;
    });
    buttonNamed('Cancel', sure).click();
    await seen(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    expect(to(remove)).toHaveLength(0);

    toggle.click();
    (await seen(() => buttonNamed('Delete conversation', document.querySelector('[role="alertdialog"]')!))).click();
    await seen(() => expect(document.querySelector('.qt-help-past-chat')).toBeNull());
    expect(to(remove)).toHaveLength(1);
  });

  it('lists a new conversation at once', async () => {
    let chats: object[] = [];
    await openDialog({
      'GET /api/v1/help-chats': () => ({ chats }),
      [CREATE]: () => {
        chats = [{ id: 'chat-1', title: 'Help: Ada', messageCount: 2 }];
        return PEOPLE;
      },
      [READ]: { messages: [] },
      [SEND]: () => reply(done('a1')),
    });
    await ask('Hello?');
    (await seen(() => buttonNamed('New help chat'))).click();
    await seen(() => buttonNamed('Help: Ada'));
  });

  it('says so when nobody can answer', async () => {
    server({ 'GET /api/v1/help-chats?action=eligibility': { characters: [] } });
    configureHelp();
    const help = TestBed.inject(HelpState);
    await mountHelp(HelpDialog);
    help.openHelpChat();
    await seen(() => expect(askTab().textContent).toContain('No eligible help characters.'));
    expect(box().disabled).toBe(true);
  });

  it('opens a page a reply points to, asking which when it names a kind', async () => {
    const people = Array.from({ length: 6 }, (_, index) => ({ id: `c${index}`, name: `Person ${index}` }));
    const { help, openTab } = await openDialog({
      [READ]: { messages: [] },
      [SEND]: () =>
        reply(
          { kind: 'toolResult', index: 0, name: 'help_navigate', success: true, result: { url: '/aurora/:id?section=prompts' } },
          { kind: 'toolResult', index: 1, name: 'help_search', success: true, result: [{ url: '/settings', title: 'Settings' }] },
        ),
      'GET /api/v1/characters': { characters: people },
    });
    help.currentChatId.set('chat-1');
    await ask('Where are the prompts?');
    (await seen(() => buttonNamed('Settings', askTab()))).click();
    expect(openTab.mock.lastCall?.[0]).toBe('settings');

    const offered = buttonNamed('Characters → Prompts');
    offered.click();
    const filter = await seen(() => {
      const field = document.querySelector<HTMLInputElement>('input[aria-label="Filter list"]');
      if (!field) throw new Error('No filter');
      return field;
    });
    expect(filter.placeholder).toBe('Filter characters...');
    expect(document.activeElement).toBe(filter);
    type(filter, 'nobody');
    await seen(() => expect(words('.qt-help-entity-picker-list')).toEqual(['No matches']));
    type(filter, 'person 4');
    await seen(() => expect(words('.qt-help-entity-picker-item')).toEqual(['Person 4']));
    // A click on the picker leaves it; one beside it puts it away.
    document.querySelector<HTMLElement>('.qt-help-entity-picker-header')!.click();
    document.querySelector<HTMLElement>('.qt-help-entity-picker-backdrop')!.click();
    await seen(() => expect(document.querySelector('.qt-help-entity-picker')).toBeNull());
    expect(openTab).toHaveBeenCalledTimes(1);
    offered.click();
    (await seen(() => buttonNamed('Person 4'))).click();
    await seen(() => expect(document.querySelector('.qt-help-entity-picker')).toBeNull());
    expect(openTab.mock.lastCall?.slice(0, 2)).toEqual(['character', expect.objectContaining({ characterId: 'c4' })]);
  });
});
