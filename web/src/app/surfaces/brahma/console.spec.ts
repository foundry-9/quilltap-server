import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { queryKeysForTopic } from '@/lib/realtime/topic-map';

import { RealtimeService } from '../../data/realtime.service';
import { settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { BrahmaConsoleView } from './brahma-console-view';
import { API, ENGINE, buttonNamed, configure, conversation, done, heldReply, mountPiece, reply, said, seen, server, tidy, type, words, type Answer, type Asked } from './testing';

tidy();
afterEach(() => localStorage.clear());

const KEY = 'quilltap:brahma-console-last-id';
const box = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
const text = () => words(document.body);
const ready = () => seen(() => expect(box().disabled).toBe(false));
const past = (id: string, title: string, more: object = {}) => ({ id, title, messageCount: 2, consoleMode: null, attachmentCount: 0, ...more });

/** An engine in the open list. */
function engine(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((option) => words(option).startsWith(name));
  if (!found) throw new Error(`No engine “${name}”`);
  return found;
}

async function openTab(routes: Record<string, Answer> = {}, remembered = '') {
  if (remembered) localStorage.setItem(KEY, remembered);
  const served = server(routes);
  configure();
  const { fixture, element } = await mountPiece(BrahmaConsoleView);
  return { ...served, fixture, element };
}
async function ask(question: string) {
  await ready();
  type(box(), question);
  await seen(() => expect(buttonNamed('Send').disabled).toBe(false));
  buttonNamed('Send').click();
}

describe('the heading', () => {
  it('names the tab once, for a screen reader', async () => {
    await openTab();
    await ready();
    expect([...document.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual(['Console · Brahma']);
  });
});

describe('the launcher', () => {
  it('says what the Console wants when no engine may use tools, once it is known', async () => {
    await openTab({ 'GET /api/v1/connection-profiles': { profiles: [{ ...ENGINE, allowToolUse: false }] } });
    await seen(() => expect(text()).toContain('The Console wants for an engine that may use tools.'));
    expect(box().disabled).toBe(true);
    expect(document.querySelector('[role="switch"]')).toBeNull();
  });

  it('says the past conversations could not be read, rather than that there are none', async () => {
    const { table } = await openTab({ [`GET ${API}`]: () => jsonResponse({ error: 'The ledger is shut.' }, 500) });
    await seen(() => expect(text()).toContain('The ledger is shut.'));
    expect(text()).not.toContain('No prior conversations');
    table[`GET ${API}`] = { chats: [past('c1', 'The Lamp')] };
    buttonNamed('Retry').click();
    await seen(() => buttonNamed('The Lamp'));
  });

  it('asks before deleting only when files go too, and keeps one that would not go', async () => {
    const list = [past('c1', 'Plain'), past('c2', 'Laden', { attachmentCount: 1, consoleMode: 'writing' })];
    const { to } = await openTab({
      [`GET ${API}`]: () => ({ chats: list }),
      [`DELETE ${API}/c1`]: () => jsonResponse({ error: 'It would not go.' }, 500),
      [`DELETE ${API}/c2`]: () => {
        list.pop();
        return {};
      },
    });
    const failed = vi.spyOn(TestBed.inject(ToastService), 'error');
    (await seen(() => buttonNamed('Delete Plain'))).click();
    await seen(() => expect(failed).toHaveBeenCalledWith('It would not go.'));
    buttonNamed('Plain');
    expect(document.querySelector('[aria-label="Writing Assistant conversation"]')).not.toBeNull();

    buttonNamed('Delete Laden').click();
    const sure = await seen(() => {
      const dialog = document.querySelector('[role="alertdialog"]');
      expect(words(dialog)).toContain('“Laden” carries 1 attached file, kept in the Brahma folder of Quilltap General. They leave with the conversation.');
      return dialog!;
    });
    expect(to(`DELETE ${API}/c2`)).toHaveLength(0);
    buttonNamed('Delete conversation', sure).click();
    await seen(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    expect(text()).not.toContain('Laden');
  });

  it('opens a writing desk with its sources on the engine chosen', async () => {
    const { to } = await openTab({
      [`POST ${API}`]: { chat: { id: 'c1' } },
      ...conversation('c1', [], { consoleMode: 'writing', contextRefs: [], context: null }),
      [`POST ${API}/c1/messages`]: () => reply({ kind: 'content', text: '# x' }, done('m')),
    });
    const desk = await seen(() => document.querySelector<HTMLButtonElement>('[role="switch"]')!);
    expect(desk.getAttribute('aria-checked')).toBe('false');
    desk.click();
    await seen(() => expect(text()).toContain('No sources named.'));
    buttonNamed('The big engine').click();
    (await seen(() => engine('The small engine'))).click();
    await seen(() => buttonNamed('The small engine'));
    await ask('A lamp.');
    await seen(() => expect(to(`POST ${API}`).map((asked) => asked.body)).toEqual([{ connectionProfileId: 'e2', mode: 'writing', context: [] }]));
    await seen(() => expect(document.querySelector('.qt-console-writing-badge')).not.toBeNull());
    expect(document.querySelector('[role="switch"]')).toBeNull();
  });

  it('keeps the question when no conversation can be opened, and says why', async () => {
    await openTab({ [`POST ${API}`]: () => jsonResponse({ error: 'That engine has gone.' }, 400) });
    await ask('Where are the stacks?');
    await seen(() => expect(words(document.querySelector('[role="alert"]'))).toBe('That engine has gone.'));
    expect(box().value).toBe('Where are the stacks?');
  });
});

describe('a conversation', () => {
  it('shows the first question while its answer is still coming (#469)', async () => {
    await openTab({ [`POST ${API}`]: { chat: { id: 'c1' } }, ...conversation('c1', []), [`POST ${API}/c1/messages`]: () => new Promise(() => {}) });
    await ask('Where are the stacks?');
    await seen(() => expect(words(document.querySelector('.qt-help-msg-user'))).toBe('Where are the stacks?'));
    await seen(() => expect(text()).toContain('Thinking…'));
    expect(localStorage.getItem(KEY)).toBe('c1');
  });

  it('draws the reply as it arrives: thinking, a query’s card, then the words', async () => {
    const held = heldReply();
    const stored: object[] = [];
    await openTab({ ...conversation('c1', () => ({ messages: stored })), [`POST ${API}/c1/messages`]: () => held.response }, 'c1');
    await ask('How many?');
    await seen(() => expect(text()).toContain('Thinking…'));
    held.frame({ kind: 'reasoning', text: 'Best look.' });
    held.frame({ kind: 'toolsDetected', count: 1, names: ['run_sql'], arguments: [{ sql: 'SELECT 1 AS n' }] });
    const card = await seen(() => {
      const summary = document.querySelector('summary[aria-label="Running SQL on main: Running…"]');
      expect(summary).not.toBeNull();
      return summary!.parentElement!;
    });
    held.frame({ kind: 'toolResult', index: 0, name: 'run_sql', success: true, result: { columns: ['n'], rows: [{ n: 1 }], rowCount: 1 } });
    held.frame({ kind: 'content', text: 'Just one.' });
    await seen(() => expect(words(card)).toContain('1 row'));
    await seen(() => expect(words(document.querySelector('.qt-help-msg-assistant'))).toBe('Just one.'));
    stored.push(said('u', 'USER', 'How many?'), said('a', 'ASSISTANT', 'Just one.', { reasoningContent: 'So it is.' }));
    held.frame(done('a'));
    held.close();
    await ready();
    expect(document.querySelectorAll('.qt-help-msg-user')).toHaveLength(1);
    expect(document.querySelectorAll('.qt-help-msg-assistant')).toHaveLength(1);
    await seen(() => expect(document.activeElement).toBe(box()));
  });

  it('stops the answer on the server, in the place of Send, and shows what was kept', async () => {
    const held = heldReply();
    const stored: object[] = [];
    const { to } = await openTab(
      {
        ...conversation('c1', () => ({ messages: stored })),
        [`POST ${API}/c1/messages`]: () => held.response,
        [`POST ${API}/c1?action=stop-turn`]: { stopped: 1, settled: true },
      },
      'c1',
    );
    await ask('How many?');
    held.frame({ kind: 'content', text: 'Some doz' });
    const stop = await seen(() => buttonNamed('Stop'));
    expect(document.querySelector('button[aria-label="Send"]')).toBeNull();
    stop.click();
    await seen(() => expect(to(`POST ${API}/c1?action=stop-turn`)).toHaveLength(1));
    await seen(() => expect(buttonNamed('Stop').disabled).toBe(true));
    stored.push(said('u', 'USER', 'How many?'), said('a', 'ASSISTANT', 'Some doz'));
    held.frame(done('a'));
    held.close();
    await ready();
    buttonNamed('Send');
    expect(words(document.querySelector('.qt-help-msg-assistant'))).toBe('Some doz');
  });

  it('shows a reply being written when the page is read again mid-run, stops it, and takes a question again', async () => {
    const stored = [said('u', 'USER', 'How many?')];
    const run = { runOpen: true };
    const { to } = await openTab(
      {
        ...conversation('c1', () => ({ messages: stored, ...run })),
        [`POST ${API}/c1?action=stop-turn`]: () => {
          run.runOpen = false;
          stored.push(said('a', 'ASSISTANT', 'Some doz'));
          return { stopped: 1, settled: true };
        },
      },
      'c1',
    );
    const stop = await seen(() => buttonNamed('Stop'));
    expect(box().disabled).toBe(true);
    expect(text()).toContain('Still at work on the answer…');
    stop.click();
    await seen(() => expect(to(`POST ${API}/c1?action=stop-turn`)).toHaveLength(1));
    await ready();
    buttonNamed('Send');
    expect(words(document.querySelector('.qt-help-msg-assistant'))).toBe('Some doz');
  });

  it('shows the reply of a run it found open when the server says the run has ended', async () => {
    const stored = [said('u', 'USER', 'How many?')];
    const run = { runOpen: true };
    await openTab(
      {
        ...conversation('c1', () => ({ messages: stored, ...run })),
      },
      'c1',
    );
    await seen(() => buttonNamed('Stop'));
    run.runOpen = false;
    stored.push(said('a', 'ASSISTANT', 'Some dozen.'));
    for (const queryKey of queryKeysForTopic('chatRuns', 'c1')) void TestBed.inject(QueryClient).invalidateQueries({ queryKey });
    await ready();
    await seen(() => expect(words(document.querySelector('.qt-help-msg-assistant'))).toBe('Some dozen.'));
  });

  it('shows the reply of a run that ended between its two reads, with no socket to say so', async () => {
    // The fallback poll, quicker than it is.
    vi.spyOn(RealtimeService.prototype, 'refetchInterval').mockImplementation(function (this: RealtimeService, pollMs) {
      return pollMs === false || this.connected() ? false : 50;
    });
    const question = said('u', 'USER', 'How many?');
    let transcriptRead!: () => void;
    const afterTranscript = new Promise<void>((resolve) => (transcriptRead = resolve));
    const { table, to } = await openTab(
      {
        ...conversation('c1', () => {
          transcriptRead();
          return { messages: [question], runOpen: true };
        }),
        // Asked a moment later: the run is over by now.
        [`GET ${API}/c1`]: async () => {
          await afterTranscript;
          return { chat: { id: 'c1', title: 'The Lamp', consoleConnectionProfileId: 'e1', consoleMode: null, contextRefs: null, context: null, runOpen: false } };
        },
      },
      'c1',
    );
    await seen(() => expect(text()).toContain('How many?'));
    expect(TestBed.inject(RealtimeService).connected()).toBe(false);
    const detailReads = to(`GET ${API}/c1`).length;
    table[`GET ${API}/c1/messages`] = { messages: [question, said('a', 'ASSISTANT', 'Some dozen.')], runOpen: false };
    await seen(() => expect(words(document.querySelector('.qt-help-msg-assistant'))).toBe('Some dozen.'));
    await ready();
    buttonNamed('Send');
    // What the conversation is, its title included, is read again too.
    await seen(() => expect(to(`GET ${API}/c1`).length).toBeGreaterThan(detailReads));
    // The run is over, so nothing goes on asking.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const reads = to(`GET ${API}/c1/messages`).length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(to(`GET ${API}/c1/messages`)).toHaveLength(reads);
  });

  it('gives a question back when the server would not take it', async () => {
    await openTab({ ...conversation('c1', []), [`POST ${API}/c1/messages`]: () => jsonResponse({ error: 'Quilltap is locked.' }, 423) }, 'c1');
    await ask('How many?');
    await seen(() => expect(words(document.querySelector('[role="alert"]'))).toBe('Quilltap is locked.'));
    await ready();
    expect(box().value).toBe('How many?');
    expect(document.querySelector('.qt-help-msg-user')).toBeNull();
  });

  it('keeps the question and says why when a lock stops the answer before it has begun', async () => {
    const stored: object[] = [];
    await openTab(
      {
        ...conversation('c1', () => ({ messages: stored })),
        [`POST ${API}/c1/messages`]: () => {
          stored.push(said('u', 'USER', 'How many?'));
          return reply({ kind: 'error', message: 'Quilltap was locked.', errorType: 'fatal_error', details: '' });
        },
      },
      'c1',
    );
    await ask('How many?');
    await seen(() => expect(words(document.querySelector('[role="alert"]'))).toBe('Quilltap was locked.'));
    await ready();
    expect(document.querySelectorAll('.qt-help-msg-user')).toHaveLength(1);
    expect(text()).not.toContain('Thinking…');
    expect(box().value).toBe('');
  });

  it('keeps what a lock left of an answer: plain words, and a note at a writing desk', async () => {
    const messages = [said('u', 'USER', 'A lamp.'), said('a', 'ASSISTANT', 'It burned')];
    await openTab({ ...conversation('c1', messages, { consoleMode: 'writing', contextRefs: [] }) }, 'c1');
    await seen(() => expect(words(document.querySelector('.qt-console-notice[role="note"]'))).toBe('It burned'));
    expect(document.querySelector('[role="toolbar"]')).toBeNull();
  });

  it('keeps each reply to its own conversation', async () => {
    const held = heldReply();
    const { asked } = await openTab(
      {
        [`GET ${API}`]: { chats: [past('c1', 'First'), past('c2', 'Second')] },
        ...conversation('c1', [said('u', 'USER', 'One?')]),
        ...conversation('c2', [said('v', 'USER', 'Two?')]),
        [`POST ${API}/c1/messages`]: () => held.response,
      },
      'c1',
    );
    await ask('And then?');
    held.frame({ kind: 'content', text: 'Of the first.' });
    await seen(() => expect(text()).toContain('Of the first.'));
    buttonNamed('Past conversations').click();
    (await seen(() => buttonNamed('Second'))).click();
    await seen(() => expect(text()).toContain('Two?'));
    await ready();
    expect(text()).not.toContain('Of the first.');
    expect(text()).not.toContain('And then?');
    buttonNamed('Past conversations').click();
    (await seen(() => buttonNamed('First'))).click();
    await seen(() => expect(text()).toContain('Of the first.'));
    expect(asked.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  it('keeps words not yet sent when the page above the composer changes', async () => {
    await openTab({ ...conversation('c1', []) }, 'c1');
    await ready();
    type(box(), 'Half a thought');
    buttonNamed('Past conversations').click();
    await seen(() => expect(text()).toContain('No prior conversations.'));
    expect(box().value).toBe('Half a thought');
  });

  it('says it could not be read, rather than that nothing was said', async () => {
    const { table } = await openTab({ ...conversation('c1', () => jsonResponse({ error: 'The page is torn.' }, 500)) }, 'c1');
    await seen(() => expect(text()).toContain('The page is torn.'));
    expect(text()).not.toContain('Pose a question to begin.');
    table[`GET ${API}/c1/messages`] = { messages: [said('u', 'USER', 'One?')] };
    buttonNamed('Retry').click();
    await seen(() => expect(text()).toContain('One?'));
  });

  it('goes back to the launcher when it is gone', async () => {
    await openTab({}, 'c1');
    await seen(() => expect(text()).toContain('No prior conversations.'));
    expect(localStorage.getItem(KEY)).toBe('');
  });

  it('leaves the caret with somebody typing elsewhere when an answer ends', async () => {
    const held = heldReply();
    await openTab({ ...conversation('c1', []), [`POST ${API}/c1/messages`]: () => held.response }, 'c1');
    const elsewhere = document.body.appendChild(document.createElement('input'));
    await ask('How many?');
    elsewhere.focus();
    held.frame(done('a'));
    held.close();
    await ready();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe('a change to a conversation', () => {
  it('shows the engine chosen at once, and the old one again if it could not be had', async () => {
    const { to } = await openTab({ ...conversation('c1', []), [`PATCH ${API}/c1?action=set-model`]: () => jsonResponse({ error: 'It has no tools.' }, 400) }, 'c1');
    const failed = vi.spyOn(TestBed.inject(ToastService), 'error');
    (await seen(() => buttonNamed('The big engine'))).click();
    (await seen(() => engine('The small engine'))).click();
    await seen(() => expect(failed).toHaveBeenCalledWith('It has no tools.'));
    await seen(() => buttonNamed('The big engine'));
    expect(to(`PATCH ${API}/c1?action=set-model`)[0].body).toEqual({ connectionProfileId: 'e2' });
  });

  it('puts a source back when it could not be taken away', async () => {
    const refs = [{ kind: 'general' }];
    const context = { conversations: [], projects: [], stores: [], general: { storeName: 'Quilltap General' }, characterVaults: [], missing: [] };
    const answers: Array<(asked: Asked) => unknown> = [() => jsonResponse({ error: 'Not now.' }, 500), () => ({ contextRefs: [], context: { ...context, general: null } })];
    const { fixture } = await openTab(
      { ...conversation('c1', [], { consoleMode: 'writing', contextRefs: refs, context }), [`PATCH ${API}/c1?action=set-context`]: (asked: Asked) => answers.shift()!(asked) },
      'c1',
    );
    const remove = () => buttonNamed('Remove Quilltap General from the context');
    (await seen(remove)).click();
    await seen(() => expect(words(document.querySelector('[role="alert"]'))).toBe('Not now.'));
    await seen(remove);
    await settle(fixture);
  });
});
