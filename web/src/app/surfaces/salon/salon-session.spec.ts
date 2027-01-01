import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { ToastService } from '../../ui/toast.service';
import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { BareSalon, CHAT_ID, HeldTurn, SalonServer, message, openSalon, seat } from './testing';

const TRANSCRIPT = `GET /api/v1/messages?chatId=${CHAT_ID}&action=transcript`;
const ids = (session: { messages: () => Array<{ id: string }> }) => session.messages().map((m) => m.id);

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('reading the chat', () => {
  it('visits it first, then shows what it holds', async () => {
    const server = new SalonServer([message('m-1', 'USER', 'Good morning.'), message('m-2', 'ASSISTANT', 'Is it?')]);
    const { session } = await openSalon(BareSalon);
    expect(ids(session)).toEqual(['m-1', 'm-2']);
    const asked = server.requests.map((r) => `${r.method} ${r.path}`);
    expect(asked.indexOf(`POST /api/v1/chats/${CHAT_ID}?action=visit`)).toBeLessThan(asked.indexOf(`GET /api/v1/chats/${CHAT_ID}`));
  });

  it('says why a chat could not be read', async () => {
    new SalonServer([], {}, { [`GET /api/v1/chats/${CHAT_ID}`]: () => jsonResponse({ error: 'gone' }, 404) });
    const { session } = await openSalon(BareSalon);
    expect(session.chat()).toBeNull();
    expect(session.data.error()).toBe('Failed to fetch chat');
  });

  it('takes a line that lands from elsewhere, reading the transcript only', async () => {
    const server = new SalonServer([message('m-1', 'USER', 'Good morning.')], { transcriptVersion: 4 } as object);
    const { session, realtime, until } = await openSalon(BareSalon);
    server.answers[`${TRANSCRIPT}&knownVersion=4`] = { version: 5, messages: [...server.chat.messages, message('m-2', 'ASSISTANT', 'From another window.')] };
    const reads = server.asked('GET', `/api/v1/chats/${CHAT_ID}`).length;
    realtime.hint('chats');
    await until(() => expect(ids(session)).toEqual(['m-1', 'm-2']));
    expect(server.requests.filter((r) => r.path === `/api/v1/chats/${CHAT_ID}` && r.method === 'GET')).toHaveLength(1);
    expect(reads).toBeGreaterThan(0);
  });

  it('never lets an older read put back what a newer one changed', async () => {
    const server = new SalonServer([message('m-1', 'USER', 'New.')], { transcriptVersion: 9 } as object);
    const { session, realtime, until } = await openSalon(BareSalon);
    server.answers[`${TRANSCRIPT}&knownVersion=9`] = { version: 7, messages: [message('m-0', 'USER', 'Old.')] };
    realtime.hint('chats');
    await until(() => expect(server.asked('GET', '/api/v1/messages')).toHaveLength(1));
    expect(ids(session)).toEqual(['m-1']);
  });

  it('keeps the line being sent through a read that has not got it yet', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Yes?')]);
    const { session, realtime, until } = await openSalon(BareSalon);
    const turn = new HeldTurn();
    server.answers[`POST /api/v1/messages?chatId=${CHAT_ID}`] = turn.response;
    void session.streams.send({ text: 'Only this.', attachedFiles: [], pendingToolResults: [], establishedFact: false });
    realtime.hint('chats');
    await until(() => expect(server.asked('GET', '/api/v1/messages')).toHaveLength(1));
    expect(session.messages().map((m) => m.content)).toEqual(['Yes?', 'Only this.']);
    turn.end();
  });
});

// Issue 1040: the header kept the old title until the chat was next read whole.
describe('a chat retitled elsewhere', () => {
  const RETITLED = 'Tea at the Lighthouse';
  const KNOWN = `${TRANSCRIPT}&knownVersion=4`;
  const open = async () => {
    const server = new SalonServer([message('m-1', 'USER', 'Good morning.')], { transcriptVersion: 4 } as object);
    return { server, ...(await openSalon(BareSalon)) };
  };
  const wholeReads = (server: SalonServer) => server.requests.filter((r) => r.method === 'GET' && r.path === `/api/v1/chats/${CHAT_ID}`).length;
  const held = () => {
    let release!: (answer: unknown) => void;
    const answer = new Promise<unknown>((resolve) => (release = resolve));
    return { answer, release };
  };

  it.each(['chatLists', 'chats'])('shows the new title on a %s hint, without reading the chat whole', async (topic) => {
    const { server, session, realtime, until } = await open();
    server.answers[KNOWN] = { unchanged: true, version: 4, title: RETITLED };
    realtime.hint(topic);
    await until(() => expect(session.chat()?.title).toBe(RETITLED));
    expect(ids(session)).toEqual(['m-1']);
    expect(wholeReads(server)).toBe(1);
  });

  it('shows the title that comes with new lines', async () => {
    const { server, session, realtime, until } = await open();
    server.answers[KNOWN] = { version: 5, title: RETITLED, messages: [...server.chat.messages, message('m-2', 'ASSISTANT', 'Is it?')] };
    realtime.hint('chats');
    await until(() => expect(ids(session)).toEqual(['m-1', 'm-2']));
    expect(session.chat()?.title).toBe(RETITLED);
  });

  it('keeps the title when the answer has none', async () => {
    const { server, session, realtime, until } = await open();
    server.answers[KNOWN] = { unchanged: true, version: 4, runOpen: true };
    realtime.hint('chatLists');
    await until(() => expect(session.data.runOpen()).toBe(true));
    expect(session.chat()?.title).toBe('Tea at Four');
  });

  it('does not undo a rename made here while the transcript was being read, and asks again', async () => {
    const { server, session, realtime, until } = await open();
    const first = held();
    let reads = 0;
    server.answers[KNOWN] = () => (++reads === 1 ? first.answer : { unchanged: true, version: 4, title: RETITLED });
    realtime.hint('chats');
    await until(() => expect(reads).toBe(1));
    await session.data.changing(Promise.resolve());
    session.data.chat.update((chat) => chat && { ...chat, title: 'My own' });
    const shown: Array<string | undefined> = [];
    const set = session.data.chat.update.bind(session.data.chat);
    vi.spyOn(session.data.chat, 'update').mockImplementation((change) => {
      set(change);
      shown.push(session.chat()?.title);
    });
    first.release({ unchanged: true, version: 4, title: 'Tea at Four' });
    await until(() => expect(session.chat()?.title).toBe(RETITLED));
    expect(shown).not.toContain('Tea at Four');
    expect(reads).toBe(2);
  });

  it('waits for a change still being written, then asks once more', async () => {
    const { server, session, realtime, until } = await open();
    let reads = 0;
    server.answers[KNOWN] = () => ({ unchanged: true, version: 4, title: RETITLED, runOpen: ++reads > 0 });
    const write = held();
    const changing = session.data.changing(write.answer);
    realtime.hint('chatLists');
    await until(() => expect(session.data.runOpen()).toBe(true));
    expect(session.chat()?.title).toBe('Tea at Four');
    expect(reads).toBe(1);
    write.release(null);
    await changing;
    await until(() => expect(session.chat()?.title).toBe(RETITLED));
    expect(reads).toBe(2);
  });

  it('is not undone by a read of the whole chat that set out before', async () => {
    const { server, session, realtime, until } = await open();
    const whole = held();
    server.answers[`GET /api/v1/chats/${CHAT_ID}`] = () => whole.answer;
    server.answers[KNOWN] = { unchanged: true, version: 4, title: RETITLED };
    const reading = session.data.fetchChat();
    await until(() => expect(wholeReads(server)).toBe(2));
    realtime.hint('chatLists');
    await until(() => expect(session.chat()?.title).toBe(RETITLED));
    whole.release({ chat: { ...server.chat, isPaused: true } });
    await reading;
    expect(session.chat()).toMatchObject({ title: RETITLED, isPaused: true });
  });

  it('is not undone by a transcript read that set out before the chat was read whole', async () => {
    const { server, session, realtime, until } = await open();
    const early = held();
    server.answers[KNOWN] = () => early.answer;
    realtime.hint('chats');
    await until(() => expect(server.asked('GET', '/api/v1/messages')).toHaveLength(1));
    server.chat = { ...server.chat, title: RETITLED };
    await session.data.fetchChat();
    early.release({ unchanged: true, version: 4, title: 'Tea at Four', runOpen: true });
    await until(() => expect(session.data.runOpen()).toBe(true));
    expect(session.chat()?.title).toBe(RETITLED);
  });
});

describe('opening a chat that was only cast', () => {
  it('raises the curtain once, narrated in the Green Room', async () => {
    const turn = new HeldTurn();
    const server = new SalonServer([], { openingState: 'pending' } as object, { [`POST /api/v1/chats/${CHAT_ID}/messages`]: turn.response });
    const { session, until } = await openSalon(BareSalon);
    await until(() => expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}/messages`)).toHaveLength(1));
    expect(session.pinnedGreenRoom()?.title).toBe('The Green Room');
    turn.frame({ kind: 'turnStart', participantId: 'seat-percival', characterName: 'Percival Quoin', chainDepth: 0 }, { kind: 'content', text: 'Welcome.' });
    await until(() => expect(session.streams.streamingContent()).toBe('Welcome.'));
    server.chat = { ...server.chat, messages: [message('m-1', 'ASSISTANT', 'Welcome.')] };
    turn.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
  });
});

describe('an opening whose greeting failed', () => {
  it('says why, and reads the chat again, now opened', async () => {
    const turn = new HeldTurn();
    const server = new SalonServer([], { openingState: 'pending' } as object, { [`POST /api/v1/chats/${CHAT_ID}/messages`]: turn.response });
    const { session, until } = await openSalon(BareSalon);
    const said = vi.spyOn(TestBed.inject(ToastService), 'error');
    await until(() => expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}/messages`)).toHaveLength(1));
    server.chat = { ...server.chat, openingState: 'done' } as typeof server.chat;
    turn.frame({ kind: 'error', message: 'The opening line failed', errorType: 'Error', details: 'the key was refused' });
    turn.end();
    await until(() => expect(session.streams.inFlight()).toBe(false));
    expect(said).toHaveBeenCalledWith('The opening line failed: the key was refused');
    await until(() => expect(session.chat()?.openingState).toBe('done'));
    // Opened: it is not raised a second time.
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}/messages`)).toHaveLength(1);
  });
});

describe('who sees what', () => {
  it('leaves out a whisper between others until all are asked for', async () => {
    new SalonServer(
      [
        message('m-1', 'ASSISTANT', 'To the room.'),
        message('m-2', 'ASSISTANT', 'To Inez alone.', { targetParticipantIds: ['seat-inez'] }),
        message('m-3', 'ASSISTANT', 'To you alone.', { targetParticipantIds: ['seat-ada'] }),
      ],
      { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] },
    );
    const { session } = await openSalon(BareSalon);
    expect(session.renderMessages().map((m) => m.id)).toEqual(['m-1', 'm-3']);
    session.showAllWhispers.set(true);
    expect(session.renderMessages().map((m) => m.id)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(session.isOverheard(session.messages()[1])).toBe(true);
    expect(session.isOverheard(session.messages()[2])).toBe(false);
  });

  // Issue 881: "Speak as" leaves the seat an AI one, so its operator counted as nobody.
  it('shows the whispers of a seat taken over while it is held, and those typed from it for good', async () => {
    new SalonServer(
      [
        message('m-1', 'USER', 'Meet me at the mill.', { participantId: 'seat-percival', targetParticipantIds: ['seat-inez'] }),
        message('m-2', 'ASSISTANT', 'At nine, then.', { participantId: 'seat-inez', targetParticipantIds: ['seat-percival'] }),
        message('m-3', 'ASSISTANT', 'You recall the mill.', { participantId: null, systemSender: 'commonplaceBook', targetParticipantIds: ['seat-percival'] }),
      ],
      { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] },
    );
    const { session } = await openSalon(BareSalon);
    const shown = () => session.renderMessages().map((m) => m.id);
    const overheard = () => session.messages().filter((m) => session.isOverheard(m)).map((m) => m.id);
    session.impersonatingParticipantIds.set(['seat-percival']);
    expect(shown()).toEqual(['m-1', 'm-2']);
    expect(overheard()).toEqual([]);
    session.impersonatingParticipantIds.set([]);
    expect(shown()).toEqual(['m-1']);
    expect(overheard()).toEqual(['m-2']);
  });

  it('shows an operator who plays nobody the private answer to their own question', async () => {
    new SalonServer(
      [
        message('m-1', 'ASSISTANT', 'In 1648.', { participantId: null, systemSender: 'carina', systemKind: 'carina-response', targetParticipantIds: [SINGLE_USER_ID] }),
        message('m-2', 'ASSISTANT', 'Ask the miller.', { participantId: null, systemSender: 'carina', systemKind: 'carina-response', targetParticipantIds: ['seat-inez'] }),
      ],
      { participants: [seat('seat-percival', 'Percival Quoin'), seat('seat-inez', 'Inez Marrow')] },
    );
    const { session } = await openSalon(BareSalon);
    expect(session.renderMessages().map((m) => m.id)).toEqual(['m-1']);
  });

  it('knows a chat where the operator plays nobody', async () => {
    new SalonServer([], { participants: [seat('seat-percival', 'Percival Quoin')] });
    const { session } = await openSalon(BareSalon);
    expect(session.seatless()).toBe(true);
  });

  it('speaks as the seat whose turn has come', async () => {
    new SalonServer([message('m-1', 'USER', 'Hello.', { participantId: 'seat-ada' }), message('m-2', 'ASSISTANT', 'Hello.')]);
    const { session, until } = await openSalon(BareSalon);
    await until(() => expect(session.activeTypingParticipantId()).toBe('seat-ada'));
    expect(session.speakingSeat()?.character?.name).toBe('Ada Thimble');
  });
});

describe('a seat taken over here', () => {
  // Issue 313: the server ends an impersonation on its own when another window does.
  it('is let go when another window lets it go, though the server’s list is what it last sent', async () => {
    const server = new SalonServer([], { impersonatingParticipantIds: [], activeTypingParticipantId: null } as object);
    const { session, until } = await openSalon(BareSalon);
    // What the drawer does when the server accepts the seat: the chat is not read again.
    session.impersonatingParticipantIds.set(['seat-percival']);
    session.activeTypingParticipantId.set('seat-percival');
    await until(() => expect(session.controlledCharacters()).toHaveLength(2));
    server.chat = { ...server.chat };
    await session.data.fetchChat();
    await until(() => expect(session.impersonatingParticipantIds()).toEqual([]));
    expect(session.activeTypingParticipantId()).not.toBe('seat-percival');
  });
});

describe('the caret when a turn ends', () => {
  // Issue 988: the drawer's edge lost the keyboard to the composer between two arrow presses.
  it('is left with a control worked by the arrow keys, and taken from a button', async () => {
    const server = new SalonServer();
    const { session } = await openSalon(BareSalon);
    const focus = vi.spyOn(session.composer, 'focus');
    const turnEnds = async () => {
      const turn = new HeldTurn();
      server.answers[`POST /api/v1/messages?chatId=${CHAT_ID}`] = turn.response;
      const asked = session.streams.continueAs('seat-percival');
      turn.end();
      await asked;
      await new Promise((resolve) => setTimeout(resolve, 250));
    };
    const edge = document.createElement('div');
    edge.setAttribute('role', 'separator');
    edge.tabIndex = 0;
    const nudge = document.createElement('button');
    document.body.append(edge, nudge);

    edge.focus();
    await turnEnds();
    expect(document.activeElement).toBe(edge);
    expect(focus).not.toHaveBeenCalled();

    nudge.focus();
    await turnEnds();
    expect(focus).toHaveBeenCalled();
  });
});

describe('sending', () => {
  it('sends nothing while a file is on its way up', async () => {
    const server = new SalonServer([], {}, { [`POST /api/v1/chats/${CHAT_ID}/files`]: () => new Promise<Response>(() => undefined) });
    const { session, toasts } = await openSalon(BareSalon);
    session.composer.setText('Is this the bridge?');
    void session.composer.attachPasted(new File(['x'], 'map.png', { type: 'image/png' }));
    expect(session.sendComposer(false)).toBe(false);
    expect(toasts.info).toHaveBeenCalledWith('One moment — your attachment is still in transit. Send again once it arrives.');
    expect(session.composer.factArmed()).toBe(false);
    expect(session.composer.text()).toBe('Is this the bridge?');
    expect(server.asked('POST', '/api/v1/messages')).toEqual([]);
  });

  it('will not establish a fact with no words in it', async () => {
    const server = new SalonServer();
    const { session, toasts } = await openSalon(BareSalon);
    session.composer.addAttachments([{ id: 'f', filename: 'a.png', filepath: 'a.png', mimeType: 'image/png', url: '/a.png' }]);
    expect(session.sendComposer(true)).toBe(false);
    expect(toasts.info).toHaveBeenCalledWith('A fact must be written down — attachments alone cannot be established.');
    expect(server.asked('POST', '/api/v1/messages')).toEqual([]);
  });

  it('hands a line to whoever takes it over, with the words still in the composer', async () => {
    const server = new SalonServer();
    const { session } = await openSalon(BareSalon);
    const taken = vi.fn().mockReturnValue(true);
    session.interceptSend = taken;
    session.composer.setText('In my own words.');
    expect(session.sendComposer(false)).toBe(true);
    expect(taken.mock.calls[0][0].text).toBe('In my own words.');
    expect(session.composer.text()).toBe('In my own words.');
    expect(server.asked('POST', '/api/v1/messages')).toEqual([]);
  });
});
