import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { $getRoot } from 'lexical';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { standInForTheBrowser } from '../../editor/pin/lexical-driver';
import type { RichEditor } from '../../editor/rich-editor';
import { clearBody, pressKey, settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { TerminalMode } from '../terminal/terminal-mode';
import { ChatComposer } from './composer';
import { SalonDialogs } from './salon-dialogs';
import { SALON_PROVIDERS } from './salon-session';
import { CHAT_ID, HeldTurn, SalonServer, button, connectSession, message, openSalon, seat } from './testing';

@Component({
  selector: 'qt-composing-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatComposer],
  template: `@if (seated()) { <qt-chat-composer /> }`,
  providers: [...SALON_PROVIDERS, TerminalMode],
})
class ComposingSalon {
  readonly session = connectSession();
  readonly dialogs = inject(SalonDialogs);
  readonly seated = signal(true);
}

const POST = `POST /api/v1/messages?chatId=${CHAT_ID}`;

async function compose(server: SalonServer) {
  const salon = await openSalon(ComposingSalon);
  const editable = salon.element.querySelector<HTMLElement>('[contenteditable]')!;
  const editor = (salon.session.composer as unknown as { editor: RichEditor }).editor;
  const write = async (text: string) => {
    editor.editor()!.update(() => void $getRoot().selectEnd().insertText(text), { discrete: true });
    await salon.until(() => expect(salon.session.composer.hasContent()).toBe(true));
  };
  const enter = async (init: KeyboardEventInit = {}) => {
    pressKey('Enter', editable, init);
    editor.editor()!.update(() => {}, { discrete: true });
    await settle(salon.fixture);
  };
  const turn = new HeldTurn();
  server.answers[POST] = turn.response;
  /** Ends the turn and waits for the room to be quiet, so nothing it puts back lands in the next test. */
  const finish = async () => {
    turn.frame({ kind: 'done', outcome: 'finished', messageId: 'r', usage: null, cacheUsage: null, attachmentResults: null, toolsExecuted: false });
    turn.end();
    await salon.until(() => expect(salon.session.streams.inFlight()).toBe(false));
  };
  return { ...salon, finish, editor, editable, write, enter, turn, sent: () => server.asked('POST', '/api/v1/messages') };
}

beforeAll(standInForTheBrowser);
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the composer', () => {
  it('lights Send in the same breath as the first letter, before anything is drawn again', async () => {
    const { element, editor } = await compose(new SalonServer());
    const send = button(element, 'Send message');
    expect(send.disabled).toBe(true);
    editor.editor()!.update(() => void $getRoot().selectEnd().insertText('A'), { discrete: true });
    expect(send.disabled).toBe(false);
    editor.editor()!.update(() => void $getRoot().clear(), { discrete: true });
    expect(send.disabled).toBe(true);
  });

  it('lights Send when there is something to send, and empties when it is sent', async () => {
    const { element, write, session, until, sent, finish } = await compose(new SalonServer());
    expect(button(element, 'Send message').disabled).toBe(true);
    await write('Good evening.');
    expect(button(element, 'Send message').disabled).toBe(false);
    button(element, 'Send message').click();
    await until(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toMatchObject({ content: 'Good evening.' });
    expect(session.composer.text()).toBe('');
    await finish();
  });

  it('sends on Enter, and not on Shift+Enter', async () => {
    const { write, enter, sent, until, session, finish } = await compose(new SalonServer());
    await write('Dear sir,');
    await enter({ shiftKey: true });
    expect(sent()).toEqual([]);
    expect(session.composer.text()).toContain('Dear sir,');
    await enter();
    await until(() => expect(sent()).toHaveLength(1));
    await finish();
  });

  it('keeps Enter for new lines in composition mode, where the send chord sends', async () => {
    const { write, enter, sent, until, finish } = await compose(new SalonServer([], { documentEditingMode: true }));
    await write('Chapter one.');
    await enter();
    expect(sent()).toEqual([]);
    await enter({ ctrlKey: true });
    await until(() => expect(sent()).toHaveLength(1));
    await finish();
  });

  it('refuses Enter aloud while somebody is speaking, and keeps the words', async () => {
    const { write, enter, sent, until, session, toasts, element, finish } = await compose(new SalonServer());
    void session.streams.continueAs('seat-percival');
    await until(() => expect(session.streams.responding()).toBe(true));
    await write('One moment,');
    await enter();
    expect(toasts.info).toHaveBeenCalledWith('One moment — the room is still speaking. Your remark waits in the composer.');
    expect(sent()).toHaveLength(1);
    expect(session.composer.text()).toBe('One moment,');
    expect(button(element, 'Send message').disabled).toBe(true);
    expect(button(element, 'Stop').disabled).toBe(false);
    await finish();
  });

  it('lights Stop while a line is re-rolled', async () => {
    const roll = new HeldTurn();
    const { session, element, until } = await compose(new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, { 'POST /api/v1/messages/m-1?action=swipe&stream=1': roll.response }));
    expect(button(element, 'Stop').disabled).toBe(true);
    const rolled = session.regeneration.regenerate('m-1');
    await until(() => expect(button(element, 'Stop').disabled).toBe(false));
    roll.frame({ kind: 'error', message: 'Stopped', errorType: 'stopped', details: '' });
    roll.end();
    await rolled;
    await until(() => expect(button(element, 'Stop').disabled).toBe(true));
  });

  it('sends a fact when it is armed, and stands down after', async () => {
    const { write, element, sent, until, host, finish, fixture } = await compose(new SalonServer());
    await write('It has always rained here.');
    const composer = (fixture.debugElement.children[0].componentInstance as { toggleFact: () => void });
    composer.toggleFact();
    await until(() => expect(element.textContent).toContain('Deus Ex Machina: this line will be established as fact'));
    button(element, 'Send as established fact').click();
    await until(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toMatchObject({ isEstablishedFact: true });
    expect(host.session.messages()[0].isEstablishedFact).toBe(true);
    await until(() => expect(element.textContent).not.toContain('Deus Ex Machina'));
    await finish();
  });

  it('arms the line when its fact shortcut is refused while somebody is speaking', async () => {
    const { write, enter, element, sent, until, session, finish } = await compose(new SalonServer());
    void session.streams.continueAs('seat-percival');
    await until(() => expect(session.streams.responding()).toBe(true));
    await write('The bridge fell overnight.');
    await enter({ ctrlKey: true, shiftKey: true });
    await until(() => expect(element.textContent).toContain('Deus Ex Machina: this line will be established as fact'));
    expect(session.composer.text()).toBe('The bridge fell overnight.');
    expect(sent()).toHaveLength(1);
    await finish();
    expect(button(element, 'Send as established fact').disabled).toBe(false);
  });

  // Issue 880: the line left without its picture, which joined the next one.
  it('holds a send until the pasted picture has arrived, and sends them together', async () => {
    let arrive!: (answer: Response) => void;
    const server = new SalonServer([], {}, { [`POST /api/v1/chats/${CHAT_ID}/files`]: () => new Promise<Response>((answer) => (arrive = answer)) });
    const { write, enter, element, editor, sent, until, session, toasts, finish } = await compose(server);
    editor.imagePaste.emit(new File(['x'], 'map.png', { type: 'image/png' }));
    await write('Is this the bridge?');
    await until(() => expect(button(element, 'Attach file').disabled).toBe(true));
    expect(button(element, 'Send message').disabled).toBe(true);
    await enter();
    expect(sent()).toEqual([]);
    expect(toasts.info).toHaveBeenCalledWith('One moment — your attachment is still in transit. Send again once it arrives.');
    expect(session.composer.text()).toBe('Is this the bridge?');
    // The fact shortcut, refused, leaves the line armed as it does while the room is speaking.
    await enter({ ctrlKey: true, shiftKey: true });
    expect(sent()).toEqual([]);
    expect(session.composer.factArmed()).toBe(true);
    session.composer.factArmed.set(false);

    arrive(jsonResponse({ file: { id: 'f-1', filename: 'map.png', filepath: 'files/map.png', mimeType: 'image/png', url: '/files/map.png' } }));
    await until(() => expect(button(element, 'Send message').disabled).toBe(false));
    expect(sent()).toEqual([]);
    await enter();
    await until(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toMatchObject({ content: 'Is this the bridge?', linkIds: ['f-1'] });
    expect(session.composer.attachedFiles()).toEqual([]);
    await finish();
  });

  it('shows an upload on its way, and sends without the file once it is cancelled (#1026)', async () => {
    const server = new SalonServer([], {}, { [`POST /api/v1/chats/${CHAT_ID}/files`]: () => new Promise<Response>(() => {}) });
    const { write, element, editor, sent, until, finish } = await compose(server);
    editor.imagePaste.emit(new File(['x'], 'map.png', { type: 'image/png' }));
    await write('Never mind the picture.');
    await until(() => expect(element.querySelector('.qt-chat-attachment-chip')?.textContent).toContain('map.png'));
    expect(button(element, 'Send message').disabled).toBe(true);

    button(element, 'Cancel upload of map.png').click();
    await until(() => expect(button(element, 'Send message').disabled).toBe(false));
    expect(element.querySelector('.qt-chat-attachment-chip')).toBeNull();
    expect(button(element, 'Attach file').disabled).toBe(false);
    button(element, 'Send message').click();
    await until(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toMatchObject({ content: 'Never mind the picture.' });
    expect((sent()[0].body as { linkIds?: string[] }).linkIds ?? []).toEqual([]);
    await finish();
  });

  it('is shut in a chat with nobody in it', async () => {
    const { element } = await compose(new SalonServer([], { participants: [seat('seat-percival', 'Percival Quoin', 'llm', { isActive: false })] }));
    expect(element.textContent).toContain('No characters in this chat');
    expect(button(element, 'Attach file').disabled).toBe(true);
  });

  // Issue 671: the operator's last seat is released in the middle of a
  // sentence, and taken up again later. The chat is open all the while.
  it('keeps the sentence when it is taken away in the middle of one, and has it when it comes back', async () => {
    const { write, host, fixture, session, element } = await compose(new SalonServer());
    await write('I was in the middle of');
    host.seated.set(false);
    await settle(fixture);
    expect(element.querySelector('[contenteditable]')).toBeNull();
    // Saved at once, not a moment later: the tab may be closed next.
    expect(localStorage.getItem(`quilltap-draft-${CHAT_ID}`)).toBe('I was in the middle of');
    expect(session.composer.text()).toBe('I was in the middle of');

    host.seated.set(true);
    await settle(fixture);
    const editor = (session.composer as unknown as { editor: RichEditor }).editor;
    expect(editor.getMarkdown()).toBe('I was in the middle of');
    editor.editor()!.update(() => void $getRoot().selectEnd().insertText(' saying so'), { discrete: true });
    expect(session.composer.text()).toBe('I was in the middle of saying so');
  });

  it('offers the tools again in a sheet, which closes on a choice', async () => {
    const { element, until, session, host } = await compose(new SalonServer());
    button(element, 'Tools').click();
    const sheet = () => document.querySelector('.qt-narrow-composer-tools-sheet');
    await until(() => expect(sheet()).not.toBeNull());
    button(sheet()!, 'Generate image').click();
    await until(() => expect(sheet()).toBeNull());
    expect(session.generateImageOpen()).toBe(true);
    // A dialog that is another folder's is opened by its name.
    const opened = vi.spyOn(host.dialogs, 'open');
    button(element, 'Post a letter').click();
    expect(opened).toHaveBeenCalledWith('compose-mail');
  });
});
