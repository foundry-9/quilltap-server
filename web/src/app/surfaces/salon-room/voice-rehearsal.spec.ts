import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CHAT_ID, SalonServer, button, message } from '../salon/testing';
import type { Submission } from '../salon/turn-streams';
import { PROFILES, openRoom } from './testing';
import { ImpersonationVoiceDialog } from './voice-dialog';
import { VoiceRehearsal } from './voice-rehearsal';

const act = (action: string, method = 'POST') => `${method} /api/v1/chats/${CHAT_ID}?action=${action}`;

// Mirrors `__tests__/unit/app/salon/hooks/useImpersonationVoice.test.ts` and `ImpersonationVoiceDialog.test.tsx`.

const PREVIEW = act('impersonation-voice-preview');
const line = (text: string): Submission => ({ text, attachedFiles: [], pendingToolResults: [] }) as unknown as Submission;

async function open(mode: 'off' | 'ask' | 'always', answers: Record<string, unknown> = {}) {
  const server = new SalonServer(
    [message('m-1', 'ASSISTANT', 'Good evening.')],
    { impersonatingParticipantIds: ['seat-percival'], activeTypingParticipantId: 'seat-percival' } as object,
    { settings: { impersonationVoiceMode: mode }, 'GET /api/v1/connection-profiles': { profiles: PROFILES }, ...answers },
  );
  const room = await openRoom(ImpersonationVoiceDialog);
  await room.until(() => expect(room.session.settings()).toBeTruthy());
  room.session.activeTypingParticipantId.set('seat-percival');
  // A send empties the composer at once, before anything is asked.
  const sent = vi.spyOn(room.session.streams, 'send').mockImplementation(async () => room.session.composer.clear() as never);
  const shutDialog = vi.spyOn(room.host.dialogs, 'close');
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  return { ...room, server, sent, shutDialog, dialog, voice: room.get(VoiceRehearsal), take: (text: string) => room.session.interceptSend!(line(text)) };
}

// jsdom scrolls nothing.
beforeEach(() => void (Element.prototype.scrollIntoView = vi.fn()));
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('VoiceRehearsal', () => {
  it('lets every line by when it is off, and those of the operator’s own seat', async () => {
    const off = await open('off');
    expect(off.take('I say.')).toBe(false);
    clearBody();
    const ask = await open('ask');
    ask.session.activeTypingParticipantId.set('seat-ada');
    expect(ask.take('I say.')).toBe(false);
  });

  it('holds a line, asks no model, and sends it as written under the seat it was written for', async () => {
    const { take, voice, sent, opened, server, session, until, dialog } = await open('ask');
    expect(take('I say.')).toBe(true);
    expect(opened).toHaveBeenCalledWith('impersonation-voice');
    await until(() => expect(dialog()?.textContent).toContain('Your draft'));
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=impersonation-voice-preview')).toHaveLength(0);
    session.activeTypingParticipantId.set('seat-ada');
    button(dialog()!, 'Send as written').click();
    await until(() => expect(sent).toHaveBeenCalledWith(expect.objectContaining({ text: 'I say.' })));
    expect(session.activeTypingParticipantId()).toBe('seat-percival');
    await until(() => expect(dialog()).toBeNull());
    expect(voice.stage()).toBe('idle');
  });

  it('names what Send will do', async () => {
    const { session, until } = await open('ask');
    await until(() => expect(session.sendCue()).toContain('Percival Quoin'));
    session.activeTypingParticipantId.set('seat-ada');
    await until(() => expect(session.sendCue()).toBeNull());
  });

  it('restates at once under always, shows what would be said, and sends that', async () => {
    const { take, voice, sent, server, until, dialog } = await open('always', {
      [PREVIEW]: { proposedMarkdown: ' One does say so. ', profileName: 'Quicksilver', modelName: 'hare' },
    });
    take('I say.');
    await until(() => expect(voice.stage()).toBe('review'));
    expect(server.asked('POST', '/api/v1/chats/chat-1?action=impersonation-voice-preview')[0].body).toMatchObject({ participantId: 'seat-percival', seedMarkdown: 'I say.' });
    expect(voice.proposal()).toBe('One does say so.');
    await until(() => expect(dialog()!.querySelector('[aria-label="What Percival Quoin will say"]')?.textContent).toContain('One does say so.'));
    await voice.send(voice.proposal());
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ text: 'One does say so.' }));
  });

  it('never holds the draft for a model that fails', async () => {
    const { take, voice, sent, toasts, until, dialog } = await open('always', { [PREVIEW]: () => jsonResponse({ error: 'The line is down.' }, 502) });
    take('I say.');
    await until(() => expect(dialog()?.textContent).toContain('Nothing came back.'));
    expect(toasts.error).toHaveBeenCalledWith('The line is down.');
    await voice.send(voice.seed());
    expect(sent).toHaveBeenCalled();
  });

  it('stays open, aloud, while the room speaks, and for a seat no longer the operator’s', async () => {
    const { take, voice, sent, toasts, session } = await open('ask');
    take('I say.');
    vi.spyOn(session.streams, 'closing').mockReturnValue(false);
    const speaking = vi.spyOn(session.streams, 'inFlight').mockReturnValue(true);
    await voice.send('I say.');
    speaking.mockReturnValue(false);
    session.impersonatingParticipantIds.set([]);
    await voice.send('I say.');
    expect(sent).not.toHaveBeenCalled();
    expect(voice.target()).not.toBeNull();
    expect(toasts.info).toHaveBeenCalledWith('One moment — the room is still speaking.');
    expect(toasts.error).toHaveBeenCalledWith('Only a character you are speaking as can say this.');
  });

  it('waits for a turn that is closing, as an ordinary line does, unless it is put away first', async () => {
    const { take, voice, sent, session, until, dialog } = await open('ask');
    let settle = (free: boolean): void => void free;
    vi.spyOn(session.streams, 'floorFree').mockImplementation(() => new Promise<boolean>((resolve) => (settle = resolve)));
    take('I say.');
    await until(() => button(dialog()!, 'Send as written'));
    button(dialog()!, 'Send as written').click();
    await until(() => expect(button(dialog()!, 'Send as written').disabled).toBe(true));
    expect(sent).not.toHaveBeenCalled();
    // The words under review are not another line's to take.
    take('Another.');
    expect(voice.seed()).toBe('I say.');
    settle(true);
    await until(() => expect(sent).toHaveBeenCalledTimes(1));

    take('And another.');
    void voice.send('And another.');
    voice.cancel();
    settle(true);
    await new Promise((resolve) => setTimeout(resolve));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('gives back what was put in the composer meanwhile', async () => {
    const { take, voice, session } = await open('ask');
    session.composer.restore({ text: 'And another thing.', attachedFiles: [], pendingToolResults: [] });
    take('I say.');
    await voice.send('I say.');
    expect(session.composer.text()).toBe('And another thing.');
    session.composer.clear();
    session.composer.restore({ text: 'What?', attachedFiles: [], pendingToolResults: [] });
    take('What?');
    await voice.send('What? Eh?');
    expect(session.composer.text()).toBe('');
  });

  it('does not throw away a review already worked on for a second line', async () => {
    const { take, voice, toasts } = await open('ask');
    take('I say.');
    voice.seed.set('I say, old thing.');
    expect(take('Another.')).toBe(true);
    expect(voice.seed()).toBe('I say, old thing.');
    expect(toasts.info).toHaveBeenCalledWith('Your last line is still under review. Send it, or put it away, and this one may follow.');
    voice.cancel();
    take('Another.');
    expect(voice.seed()).toBe('Another.');
  });

  it('ignores a restatement that arrives after the review is over', async () => {
    let speak = (): void => {};
    const { take, voice, shutDialog } = await open('always', {
      [PREVIEW]: async () => {
        await new Promise<void>((resolve) => (speak = resolve));
        return { proposedMarkdown: 'Too late.' };
      },
    });
    take('I say.');
    voice.cancel();
    expect(shutDialog).toHaveBeenCalledWith('impersonation-voice');
    speak();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(voice.stage()).toBe('idle');
    expect(voice.proposal()).toBe('');
  });
});
