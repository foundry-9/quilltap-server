import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { SkipBanner } from '../salon/skip-banner';
import { SalonServer, button, message } from '../salon/testing';
import { openRoom } from './testing';

// The banner is L3's; what is behind its button is this lane's.

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Skip, over the composer', () => {
  it('is there while the last turn closes, waits for the floor, and is shut until it has it', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Good evening.')], {}, {
      'POST /api/v1/chats/chat-1?action=turn-skip-user': { success: true, turn: { nextSpeakerId: null, reason: 'x', cycleComplete: false }, state: { queue: [] } },
    });
    const { element, session, until } = await openRoom(SkipBanner);
    await until(() => button(element, 'Skip'));
    vi.spyOn(session.streams, 'closing').mockReturnValue(true);
    let settle = (free: boolean): void => void free;
    vi.spyOn(session.streams, 'floorFree').mockImplementation(() => new Promise<boolean>((resolve) => (settle = resolve)));
    session.data.setMessages((rows) => [...rows]);
    await until(() => button(element, 'Skip'));
    button(element, 'Skip').click();
    await until(() => expect(button(element, 'Skip').disabled).toBe(true));
    const passes = () => server.asked('POST', '/api/v1/chats/chat-1?action=turn-skip-user');
    expect(passes()).toHaveLength(0);
    settle(true);
    await until(() => expect(passes()).toHaveLength(1));
    await until(() => expect(button(element, 'Skip').disabled).toBe(false));
  });
});
