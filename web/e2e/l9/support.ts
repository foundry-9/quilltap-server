/**
 * What the terminal specs share (5.0 port, lane L9): a chat to open a terminal
 * in, and the steps a person takes to do it.
 */

import { expect, type Page } from '@playwright/test';

import type { Instance } from '../support/harness';

interface Created {
  id: string;
}

/** A chat between two made-up characters, one of them played. Returns its id. */
export async function makeChat(instance: Instance, title: string): Promise<string> {
  const character = async (name: string): Promise<string> => {
    const { json } = await instance.api<{ character: Created }>('/api/v1/characters', { method: 'POST', body: { name } });
    return json!.character.id;
  };
  const { json: profiles } = await instance.api<{ profiles: Created[] }>('/api/v1/connection-profiles');
  const { json } = await instance.api<{ chat: Created }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title,
      participants: [
        { type: 'CHARACTER', characterId: await character('Ada Thimble'), controlledBy: 'user' },
        { type: 'CHARACTER', characterId: await character('Percival Quoin'), connectionProfileId: profiles!.profiles[0].id },
      ],
    },
  });
  return json!.chat.id;
}

/** How many of the chat's terminals have a shell running. */
export async function runningTerminals(instance: Instance, chatId: string): Promise<number> {
  const { json } = await instance.api<{ sessions: Array<{ live: boolean }> }>(`/api/v1/terminals?chatId=${chatId}`);
  return json!.sessions.filter((session) => session.live).length;
}

/** The chat's terminal tab. */
export const terminalTab = (page: Page, title: string) => page.getByRole('tab', { name: `Terminal: ${title}`, exact: true });

/** The chat's own tab. */
export const chatTab = (page: Page, title: string) => page.getByRole('tab', { name: title, exact: true });

/** Where what is typed goes: the one terminal on screen. */
export const terminalInput = (page: Page) => page.getByRole('textbox', { name: 'Terminal input' });

/**
 * Opens the chat and waits for its first turn, which begins by itself, to end:
 * a reply that lands later moves the transcript and the caret.
 */
export async function openChat(page: Page, chatId: string): Promise<void> {
  await page.goto(`/workspace?open=salon&chatId=${chatId}`);
  await expect(page.getByText(/^The stand-in heard:/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeDisabled();
}

/**
 * Opens the chat and starts a terminal from its composer. Ends when the Salon
 * has read the chat again and looked the session up, which it does once the
 * terminal is started: a pane hidden before then is opened again by the answer.
 */
export async function openTerminal(page: Page, chatId: string, title: string): Promise<void> {
  await openChat(page, chatId);
  let started = false;
  const lookedUp = page.waitForResponse((response) => {
    const { pathname } = new URL(response.url());
    const method = response.request().method();
    if (method === 'POST' && pathname === '/api/v1/terminals') started = true;
    return started && method === 'GET' && /^\/api\/v1\/terminals\/[0-9a-f-]+$/.test(pathname);
  });
  await page.getByRole('button', { name: 'Open terminal', exact: true }).click();
  await expect(terminalTab(page, title)).toHaveAttribute('aria-selected', 'true');
  await expect(terminalInput(page)).toBeFocused();
  await (await lookedUp).finished();
}

/**
 * Has the shell run `command` on a cleared screen, and waits for what it
 * prints. What is typed before the terminal has connected is dropped, so the
 * line is typed again until it is answered; the screen is cleared because the
 * shell's long prompt is drawn over what is there when the terminal is resized.
 */
export async function runLine(page: Page, command: string, answer: string): Promise<void> {
  await expect(async () => {
    await terminalInput(page).focus();
    await page.keyboard.press('Control+c');
    await page.keyboard.type(`clear; ${command}`);
    await page.keyboard.press('Enter');
    await expect(page.getByText(answer, { exact: true })).toBeVisible({ timeout: 2_000 });
  }).toPass();
}

/**
 * Has the shell print `quag<n>mire`. The number is worked out by the shell, so
 * the word on screen is its answer and not what was typed.
 */
export async function runCommand(page: Page, n: number): Promise<void> {
  await runLine(page, `echo quag$((${n - 1} + 1))mire`, `quag${n}mire`);
}

/** Hides the terminal's pane; its shell runs on. */
export async function hidePane(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Close terminal pane', exact: true }).click();
  await expect(terminalTab(page, title)).toHaveCount(0);
}

/** Ariel's announcement that a terminal was opened: a press shows it and hides it. */
export const announcement = (page: Page) => page.getByRole('button', { name: /^Ariel terminal opened/ });
