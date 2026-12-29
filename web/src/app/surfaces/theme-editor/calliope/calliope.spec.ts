import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyChangeSet } from '@/lib/themes/assist/change-set';
import type { ProposalView } from '@/lib/ui/theme-editor/calliope-client';

import { clearBody, settle } from '../../../testing/dom';
import { DraftEditor } from '../draft-editor';
import { EMPTY_TOKENS, draftDetail, hasNamed, mountAtelier, named, pick, server, type, words, type Answer, type Asked } from '../testing';
import { ConsoleMessageAttachments } from './console-message-attachments';
import { ProposalCard } from './proposal-card';

const OPERATIONS = [{ op: 'set-token' as const, token: '--theme-primary', value: '#123456' }];

function proposal(over: Partial<ProposalView> = {}): ProposalView {
  return {
    id: 'p1',
    createdAt: '2026-11-16T12:00:00.000Z',
    title: 'Ink blue',
    reason: 'A deeper primary for the buttons.',
    state: 'offered',
    draftChanged: false,
    review: {
      lines: [{ subject: 'Primary (--theme-primary)', action: 'set', before: 'the default', after: '#123456' }],
      warnings: [],
      removed: [],
      contrastWorse: [],
      contrastFixed: [],
      tokensChanged: true,
      cssChanged: false,
    },
    staleReason: null,
    operations: OPERATIONS,
    ...over,
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('a proposal’s card', () => {
  const card = (over: Partial<ProposalView> = {}, state = { trying: false, busy: false }) =>
    mountAtelier(ProposalCard, { inputs: { proposal: proposal(over), ...state } });

  it('shows the proposal in words and offers Try, Keep and Discard', async () => {
    const { fixture, element } = await card();
    const heard: string[] = [];
    const { tried, kept, discarded } = fixture.componentInstance;
    tried.subscribe(() => heard.push('try'));
    kept.subscribe(() => heard.push('keep'));
    discarded.subscribe(() => heard.push('discard'));
    expect(words(element.querySelector('ul'))).toBe('Primary (--theme-primary): set — the default → #123456');
    const actions = named('[role="group"]', 'Decide on Ink blue');
    for (const name of ['Try', 'Keep', 'Discard']) named('button', name, actions).click();
    expect(heard).toEqual(['try', 'keep', 'discard']);
  });

  it('offers to stop trying while the preview wears it, and holds its actions while busy', async () => {
    const { element } = await card({}, { trying: true, busy: true });
    expect(words(element.querySelector('.qt-badge'))).toBe('Trying');
    expect(hasNamed('button', 'Try')).toBe(false);
    for (const name of ['Stop trying', 'Keep', 'Discard']) expect(named<HTMLButtonElement>('button', name).disabled).toBe(true);
  });

  it('names what it breaks and what it mends', async () => {
    const change = { foreground: 'a', background: 'b', kind: 'text', mode: 'dark' as const, threshold: 4.5, before: { status: 'pass' as const, ratio: 5 }, after: { status: 'unchecked' as const } };
    const { element } = await card({
      review: { ...proposal().review!, contrastWorse: [change], contrastFixed: [change, change], removed: [{ severity: 'error', source: 'hooks', message: 'x' }] },
    });
    expect(words(element)).toContain('a on b (dark): 5:1 → unchecked, needs 4.5:1');
    expect(words(element.querySelector('.qt-text-success'))).toBe('Mends 2 contrast pairs and 1 issue.');
  });

  it('says a stale proposal no longer applies, and shows a decided one without actions', async () => {
    const stale = await card({ state: 'stale', review: null, staleReason: 'the token has gone' });
    expect(words(stale.element)).toContain('The draft has changed and this no longer applies: the token has gone');
    expect(hasNamed('button', 'Ask her again')).toBe(true);
    clearBody();
    const kept = await card({ state: 'kept' });
    expect(words(kept.element.querySelector('.qt-badge-success'))).toBe('Kept');
    expect(kept.element.querySelector('button')).toBeNull();
  });
});

describe('a message’s attachments', () => {
  it('shows pictures, files and what is gone, and opens a picture', async () => {
    const base = { mimeType: 'x', mountPointId: 'mp', missing: false, isImage: false };
    const { fixture, element } = await mountAtelier(ConsoleMessageAttachments, {
      inputs: {
        attachments: [
          { ...base, id: '1', filename: 'dusk.png', path: 'Calliope/dusk.png', isImage: true },
          { ...base, id: '2', filename: 'notes.txt', path: 'Calliope/notes.txt' },
          { ...base, id: '3', filename: 'lost.png', path: null, mountPointId: null, missing: true },
        ],
      },
    });
    const [, notes, lost] = element.querySelectorAll('li');
    expect(notes.querySelector('a')!.getAttribute('href')).toContain('/mount-points/mp/');
    expect(lost.querySelector('s')!.textContent).toBe('lost.png');
    named('button', 'View dusk.png').click();
    await settle(fixture);
    expect(hasNamed('[role="dialog"]', 'dusk.png')).toBe(true);
  });
});

describe('Calliope in the draft editor', () => {
  let answer: Answer;
  let asked: Asked[];
  let proposals: ProposalView[];
  let detail = draftDetail();

  beforeEach(() => {
    detail = draftDetail();
    answer = () => undefined;
    proposals = [proposal(), proposal({ id: 'p2', title: 'Old idea', state: 'stale', review: null, staleReason: 'the draft has changed' })];
    const row = (id: string, role: string, content: unknown) => ({ id, type: 'message', role, content: typeof content === 'string' ? content : JSON.stringify(content), createdAt: '2026-11-16T12:00:00.000Z' });
    const applied = applyChangeSet({ tokens: EMPTY_TOKENS, css: null }, { operations: OPERATIONS });
    asked = server((request) => {
      const special = answer(request);
      if (special) return special;
      const { method, url } = request;
      if (url.startsWith('/api/v1/calliope?draftId=')) return { json: { chats: [{ id: 'c1', title: 'Inkier', messageCount: 3, consoleConnectionProfileId: 'big' }] } };
      if (url === '/api/v1/calliope/c1/messages' && method === 'GET') {
        return {
          json: {
            messages: [
              row('u1', 'USER', 'Something inkier'),
              row('t1', 'TOOL', { toolName: 'theme_read_draft', success: true }),
              row('t2', 'TOOL', { toolName: 'theme_propose', success: false }),
              row('p1', 'TOOL', { toolName: 'theme_propose', success: true }),
              row('p2', 'TOOL', { toolName: 'theme_propose', success: true }),
            ],
            proposals,
            draftMissing: false,
          },
        };
      }
      if (url.endsWith('c1?action=try')) return { json: { proposalId: 'p1', tokens: applied.ok ? applied.tokens : EMPTY_TOKENS, custom: '.qt-card { outline: 1px solid red; }' } };
      if (url.endsWith('c1?action=keep')) {
        proposals = [proposal({ state: 'kept' }), proposals[1]];
        return { json: { proposalId: 'p1', operations: OPERATIONS, draftChanged: false } };
      }
      if (url.endsWith('c1?action=discard')) {
        proposals = [proposal({ state: 'discarded' }), proposals[1]];
        return { json: {} };
      }
      if (url === '/api/v1/connection-profiles') {
        const profile = (id: string, allowToolUse = true) => ({ id, name: id, provider: 'P', modelName: 'm', allowToolUse });
        return { json: { profiles: [profile('big'), profile('small'), profile('mute', false)] } };
      }
      return undefined;
    });
  });

  async function openPanel() {
    const view = await mountAtelier(DraftEditor, { inputs: { detail, mode: signal('light')() } });
    const settled = async () => {
      for (let i = 0; i < 5; i++) {
        await settle(view.fixture);
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
    /** Open her panel, by its button unless something else has asked for it. */
    const open = async (asked = false) => {
      if (!asked) named('button', 'Calliope').click();
      await vi.waitFor(async () => {
        await settled();
        named('section', 'Calliope');
        expect(hasNamed('[role="group"]', 'Decide on Ink blue')).toBe(true);
      });
    };
    return { ...view, settled, open, message: () => named<HTMLTextAreaElement>('textarea', 'Message') };
  }

  /** A streamed answer of these frames. */
  const stream = (...frames: unknown[]) => new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });

  it('opens on her latest conversation, with her tools in quiet lines and a card for each proposal', async () => {
    const view = await openPanel();
    await view.open();
    const log = named('[role="log"]', 'Conversation with Calliope');
    expect(named<HTMLSelectElement>('select', 'Conversation').value).toBe('c1');
    expect([...log.querySelectorAll('p.pl-10')].map(words)).toEqual(['Read the draft', 'A proposal did not pass her checks; she mended it']);
    expect(log.querySelectorAll('article')).toHaveLength(2);
    expect(words(named('section', 'Calliope').querySelector('header p'))).toBe('On “My Theme”');
    named('button', 'Start a new conversation').click();
    await view.settled();
    expect(words(log)).toBe('Tell her the look you are after — a mood, a palette, a period, a picture — and she will set down proposals for you to try, keep or discard.');
  });

  it('tries a proposal in the preview without touching the draft, and stops trying', async () => {
    const view = await openPanel();
    await view.open();
    named('button', 'Try').click();
    await view.settled();
    expect(view.theme.css()).toContain('#123456');
    expect(view.theme.css()).toContain('outline: 1px solid red');
    named('button', 'Stop trying').click();
    await view.settled();
    expect(view.theme.css()).not.toContain('#123456');
    expect(asked.some((request) => request.method === 'PUT')).toBe(false);
  });

  it('keeps a proposal through the edit path, as one undo step', async () => {
    const view = await openPanel();
    await view.open();
    named('button', 'Keep').click();
    await view.settled();
    expect(view.toast.success).toHaveBeenCalledWith('Kept “Ink blue”.');
    expect(view.theme.css()).toContain('#123456');
    expect(words(document.querySelector('article .qt-badge'))).toBe('Kept');
    named('button', 'Undo').click();
    await view.settled();
    expect(view.theme.css()).not.toContain('#123456');
  });

  it('discards a proposal, and asks her again about a stale one', async () => {
    const view = await openPanel();
    await view.open();
    named('button', 'Discard').click();
    await view.settled();
    expect(words(document.querySelector('article .qt-badge'))).toBe('Discarded');
    named('button', 'Ask her again').click();
    await view.settled();
    expect(view.message().value).toMatch(/^Your proposal "Old idea" no longer applies/);
  });

  it('is handed an issue, opening with the request begun', async () => {
    detail = draftDetail({ issues: [{ severity: 'warning', message: 'An odd token' }] });
    const view = await openPanel();
    named('button', 'Ask Calliope').click();
    await view.open(true);
    expect(view.message().value).toBe('The draft has this warning:\nAn odd token\n\nPlease propose a fix.');
  });

  it('offers only the models that may use tools, and changes hers', async () => {
    answer = ({ method }) => (method === 'PATCH' ? { json: {} } : undefined);
    const view = await openPanel();
    await view.open();
    document.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click();
    await view.settled();
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"][aria-selected]')];
    expect(options.map(words)).toEqual(['bigP · m', 'smallP · m']);
    options[1].click();
    await view.settled();
    expect(asked.find((request) => request.method === 'PATCH')).toMatchObject({ url: '/api/v1/calliope/c1?action=set-model', body: { connectionProfileId: 'small' } });
  });

  it('shows an answer being written when the panel is read again mid-run, and stops it', async () => {
    let runOpen = true;
    answer = ({ url, method }) => {
      if (url === '/api/v1/calliope/c1/messages' && method === 'GET') return { json: { messages: [], proposals, draftMissing: false, runOpen } };
      if (url.endsWith('c1?action=stop-turn')) {
        runOpen = false;
        return { json: { stopped: 1, settled: true } };
      }
      return undefined;
    };
    const view = await openPanel();
    named('button', 'Calliope').click();
    await vi.waitFor(async () => {
      await view.settled();
      expect(hasNamed('button', 'Stop')).toBe(true);
    });
    expect(view.message().disabled).toBe(true);
    expect(words(named('[role="log"]', 'Conversation with Calliope'))).toContain('Considering…');
    named('button', 'Stop').click();
    await vi.waitFor(async () => {
      await view.settled();
      expect(hasNamed('button', 'Send')).toBe(true);
    });
    expect(asked.filter(({ url }) => url.endsWith('stop-turn'))).toHaveLength(1);
    expect(view.message().disabled).toBe(false);
  });

  it('says when her conversations could not be read, and opens on the latest once they are', async () => {
    let shut = true;
    answer = ({ url }) => (shut && url.startsWith('/api/v1/calliope?draftId=') ? { status: 500, json: { error: 'The ledger is shut.' } } : undefined);
    const view = await openPanel();
    named('button', 'Calliope').click();
    await vi.waitFor(async () => {
      await view.settled();
      expect(words(document.querySelector('.qt-alert-error p'))).toBe('The ledger is shut.');
    });

    shut = false;
    named('button', 'Retry').click();
    await vi.waitFor(async () => {
      await view.settled();
      expect(named<HTMLSelectElement>('select', 'Conversation').value).toBe('c1');
    });
    expect(document.querySelector('.qt-alert-error')).toBeNull();
  });

  it('begins a conversation with the first message of a new one', async () => {
    answer = ({ url, method }) => {
      if (method !== 'POST') return undefined;
      return url === '/api/v1/calliope' ? { status: 201, json: { chat: { id: 'c2' } } } : url === '/api/v1/calliope/c2/messages' ? stream({ kind: 'content', text: 'Brass.' }) : undefined;
    };
    const view = await openPanel();
    await view.open();
    named('button', 'Start a new conversation').click();
    await view.settled();
    type(view.message(), 'A harbour');
    await view.settled();
    named('button', 'Send').click();
    await view.settled();
    const posts = asked.filter((request) => request.method === 'POST');
    expect(posts.map((request) => [request.url, request.body['draftId'] ?? request.body['content']])).toEqual([
      ['/api/v1/calliope', 'my-theme'],
      ['/api/v1/calliope/c2/messages', 'A harbour'],
    ]);
    expect(view.message().value).toBe('');
  });

  describe('a picture her model cannot read', () => {
    const ROUTE = { kind: 'described', describer: { id: 'd1', name: 'Cloud Eye', sameProviderAsConversation: false } };
    const NEXT = { kind: 'described', describer: { id: 'd2', name: 'Second Eye', sameProviderAsConversation: false } };
    let refuse: unknown;

    async function withPicture() {
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
      answer = ({ url, method }) => {
        if (url.endsWith('?action=upload')) return { json: { id: 'f1', filename: 'dusk.png', mimeType: 'image/png', size: 3 } };
        if (url.endsWith('?action=discard-upload')) return { json: { outcome: 'deleted' } };
        if (url.includes('action=picture-route')) return { json: { route: url.includes('tried=d1') ? NEXT : ROUTE } };
        if (url.endsWith('/messages') && method === 'POST') return refuse ? { status: 409, json: { error: 'Refused', details: refuse } } : stream();
        return undefined;
      };
      const view = await openPanel();
      await view.open();
      pick([...named('section', 'Calliope').querySelectorAll<HTMLInputElement>('input[type="file"]')][0], [new File(['png'], 'dusk.png', { type: 'image/png' })]);
      await view.settled();
      return view;
    }
    const note = () => words(document.querySelector('.qt-console-attachment-note'));

    it('names the describer before Send, and discards the picture when it is removed', async () => {
      refuse = null;
      const view = await withPicture();
      expect(note()).toBe('This model will get a written description of your picture, not the picture. Described by Cloud Eye.');
      named('button', 'Remove dusk.png').click();
      await view.settled();
      expect(note()).toBe('');
      expect(asked.at(-1)).toMatchObject({ url: '/api/v1/calliope?action=discard-upload', body: { fileId: 'f1' } });
    });

    it('keeps the message and the picture when the describer fails, names the next, and sends there only when asked', async () => {
      refuse = { code: 'PICTURE_NOT_DESCRIBED', reason: 'not-described', failed: { id: 'd1', name: 'Cloud Eye' }, tried: ['d1'], route: NEXT };
      const view = await withPicture();
      type(view.message(), 'Like this');
      await view.settled();
      named('button', 'Send').click();
      await view.settled();
      expect(view.message().value).toBe('Like this');
      expect(note()).toContain("Cloud Eye couldn't describe your picture. We won't send your picture to Second Eye unless you choose Send again.");
      refuse = null;
      named('button', 'Send').click();
      await view.settled();
      const sent = asked.filter((request) => request.url.endsWith('/messages') && request.method === 'POST').map((request) => request.body['pictureRoute']);
      expect(sent).toMatchObject([{ tried: [] }, { tried: ['d1'] }]);
      expect(view.message().value).toBe('');
      expect(note()).toBe('');
    });
  });

  it('deletes a conversation once confirmed', async () => {
    answer = ({ method }) => (method === 'DELETE' ? { json: {} } : undefined);
    const view = await openPanel();
    await view.open();
    named('button', 'Delete Inkier').click();
    await view.settled();
    expect(words(document.querySelector('[role="alertdialog"] p'))).toBe(
      '“Inkier” and its proposals will go, with any pictures attached to it that still sit in the Calliope folder of Quilltap General. What you have kept stays in the draft.',
    );
    named('button', 'Delete conversation').click();
    await view.settled();
    expect(asked.some((request) => request.method === 'DELETE' && request.url === '/api/v1/calliope/c1')).toBe(true);
    expect(named<HTMLSelectElement>('select', 'Conversation').value).toBe('');
  });
});
