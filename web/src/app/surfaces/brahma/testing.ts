import { afterEach, beforeEach, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { server as anyServer, type Answer } from '../help/testing';

/** Helpers for the Console's specs, over Help's: both are a chat beside the page. */
export { buttonNamed, configureHelp as configure, done, heldReply, mountHelp as mountPiece, reply, seen, type } from '../help/testing';
export type { Answer, Asked } from '../help/testing';

export const API = '/api/v1/brahma-console';
export const ENGINE = { id: 'e1', name: 'The big engine', provider: 'OPENAI', modelName: 'big', isDefault: true, allowToolUse: true };
export const OTHER = { id: 'e2', name: 'The small engine', provider: 'OPENAI', modelName: 'small', isDefault: false, allowToolUse: true };

/** A conversation's own answers: what it is and what it holds. */
export function conversation(id: string, messages: Answer, detail: object = {}): Record<string, Answer> {
  return {
    [`GET ${API}/${id}/messages`]: typeof messages === 'function' ? messages : { messages },
    [`GET ${API}/${id}`]: { chat: { id, title: 'The Lamp', consoleConnectionProfileId: 'e1', consoleMode: null, contextRefs: null, context: null, ...detail } },
  };
}

export const said = (id: string, role: 'USER' | 'ASSISTANT' | 'TOOL', content: string, more: object = {}): object => ({ id, type: 'message', role, content, ...more });

export const server = (routes: Record<string, Answer> = {}) =>
  anyServer({ 'GET /api/v1/connection-profiles': { profiles: [ENGINE, OTHER] }, [`GET ${API}`]: { chats: [] }, ...routes });

/** Clean up around each of a file's specs. */
export function tidy(): void {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    clearBody();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

export const words = (element: Element | null | undefined): string => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
