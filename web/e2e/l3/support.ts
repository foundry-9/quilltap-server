/**
 * What the Salon's specs share (5.0 port, lane L3): a chat between two made-up
 * characters, one of them played, and the parts of the page a person uses.
 */

import { expect, type Locator, type Page } from '@playwright/test';

import { STAND_IN_MODELS, type Instance } from '../support/harness';
import type { ProviderStandIn, StandInAnswer, StandInChatBody } from '../support/provider-stand-in';

interface Created {
  id: string;
}

export const PLAYED = 'Ada Thimble';
export const VOICED = 'Percival Quoin';

/** A chat between the two. Its first turn runs when it is first opened. */
export async function makeChat(instance: Instance, title: string, others: string[] = []): Promise<string> {
  const character = async (name: string): Promise<string> => {
    const { json } = await instance.api<{ character: Created }>('/api/v1/characters', { method: 'POST', body: { name } });
    return json!.character.id;
  };
  const { json: profiles } = await instance.api<{ profiles: Created[] }>('/api/v1/connection-profiles');
  const connectionProfileId = profiles!.profiles[0].id;
  const voiced = async (name: string) => ({ type: 'CHARACTER', characterId: await character(name), connectionProfileId });
  const participants = [
    { type: 'CHARACTER', characterId: await character(PLAYED), controlledBy: 'user' },
    await voiced(VOICED),
  ];
  for (const name of others) participants.push(await voiced(name));
  const { json } = await instance.api<{ chat: Created }>('/api/v1/chats', { method: 'POST', body: { title, participants } });
  return json!.chat.id;
}

/** The characters' lines, one after another, the last again and again. The background's requests ask another model, and hear `{}`. */
export function speak(provider: ProviderStandIn, ...lines: StandInAnswer[]): void {
  const waiting = [...lines];
  provider.reply = (body) => {
    if (!isTurn(body)) return '{}';
    return (waiting.length > 1 ? waiting.shift() : waiting[0]) ?? 'Quite so.';
  };
}

/** Whether a request is a character's turn. */
export const isTurn = (body: StandInChatBody): boolean => body.model === STAND_IN_MODELS[0];

/** A promise a spec settles by hand. */
export function latch(): { settled: Promise<void>; release: () => void } {
  let release = () => {};
  const settled = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { settled, release };
}

export const composer = (page: Page): Locator => page.getByRole('textbox', { name: 'Message', exact: true });
export const sendButton = (page: Page): Locator => page.getByRole('button', { name: 'Send message', exact: true });
export const stopButton = (page: Page): Locator => page.getByRole('button', { name: 'Stop', exact: true });

/** The transcript's line that says `text`. */
export const line = (page: Page, text: string | RegExp): Locator =>
  page.locator('.qt-chat-message-row').filter({ hasText: text });

/** One of a line's own actions. */
export const action = (row: Locator, name: string): Locator => row.getByRole('button', { name, exact: true });

/**
 * Stops the reply, and waits for the server's answer, which comes once what was
 * said is kept. The button is dim as soon as it is pressed, so {@link quiet}
 * does not tell, and a page that is left before then takes the request with it.
 */
export async function stop(page: Page): Promise<void> {
  const answered = page.waitForResponse((response) => new URL(response.url()).searchParams.get('action') === 'stop-turn');
  await Promise.all([answered, stopButton(page).click()]);
}

/** Nobody is speaking. */
export async function quiet(page: Page): Promise<void> {
  await expect(stopButton(page)).toBeDisabled();
}

/** The line is the server's row, and not the bubble it was sent as: what is opened on the bubble goes when the row comes. */
export async function saved(row: Locator): Promise<void> {
  await expect(row).not.toHaveAttribute('data-message-id', /^temp-/);
}

/** Opens the chat and waits for its first turn to say `opening` and end. */
export async function openChat(page: Page, chatId: string, opening: string): Promise<void> {
  await page.goto(`/workspace?open=salon&chatId=${chatId}`);
  await expect(line(page, opening)).toBeVisible();
  await quiet(page);
  await expect(composer(page)).toBeEditable();
}

/**
 * Holds back the reads `held` picks, from the next line sent until the latch is
 * released. Never hold them from the start: {@link openChat} can return before
 * the read that ends the opening turn has gone out (Stop is dim by then, and
 * nothing on the page tells the two apart), and with that read held the floor
 * is never free and the line never leaves the composer.
 */
export async function holdOnceSent(page: Page, held: (url: URL) => boolean): Promise<ReturnType<typeof latch>> {
  const hold = latch();
  let sent = false;
  page.on('request', (request) => {
    sent ||= request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/messages';
  });
  await page.route(held, async (route) => {
    if (sent) await hold.settled;
    await route.fallback();
  });
  return hold;
}

/** Types a line and sends it with the button. */
export async function say(page: Page, text: string): Promise<void> {
  // A composer still shut after a turn takes no keys.
  await expect(composer(page)).toBeEditable();
  await composer(page).click();
  await page.keyboard.type(text);
  await sendButton(page).click();
}
