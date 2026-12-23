/**
 * What Help's specs share (5.0 port, lane L31).
 */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/harness';
import type { ProviderStandIn, StandInAnswer, StandInChatBody } from '../support/provider-stand-in';

export const help = (page: Page): Locator => page.getByRole('dialog', { name: 'Help', exact: true });
export const helpTab = (page: Page, name: 'Guide' | 'Ask'): Locator => help(page).getByRole('tab', { name, exact: true });
export const question = (page: Page): Locator => help(page).getByRole('textbox', { name: 'Message', exact: true });

/** A made-up character who may answer in Help, on the instance's own profile. */
export async function makeHelper(instance: Instance, name: string): Promise<string> {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name, defaultHelpToolsEnabled: true } });
  return json!.character.id;
}

/** Opens Help from the menus. */
export async function openHelp(page: Page): Promise<void> {
  await page.goto('/workspace');
  await openHelpHere(page);
}

/** Opens Help without leaving the page. */
export async function openHelpHere(page: Page): Promise<void> {
  const rail = page.getByRole('complementary', { name: 'Main navigation' });
  // Until the page knows who can answer, both UIs take the click and do nothing with it.
  await expect(async () => {
    await rail.getByRole('button', { name: 'Help', exact: true }).click();
    await expect(help(page)).toBeVisible({ timeout: 1000 });
  }).toPass();
}

/** Asks from whichever composer is on show. */
export async function ask(page: Page, words: string): Promise<void> {
  await expect(question(page)).toBeEditable();
  await question(page).fill(words);
  await help(page).getByRole('button', { name: 'Send', exact: true }).click();
}

/** Whether a request is a help character's turn, and not the server's own work behind it. */
export const isHelpTurn = (body: StandInChatBody): boolean => !!body.tools;

/** The help characters' answers, one after another, the last again and again. */
export function answer(provider: ProviderStandIn, ...answers: StandInAnswer[]): void {
  const waiting = [...answers];
  provider.reply = (body) => {
    if (!isHelpTurn(body)) return '{}';
    return (waiting.length > 1 ? waiting.shift() : waiting[0]) ?? 'Quite so.';
  };
}

/** Gives the instance's model a window the help pages fit in: a help character is sent the page about the screen in front. */
export async function readyModel(instance: Instance): Promise<void> {
  const { json } = await instance.api<{ profiles: Array<{ id: string }> }>('/api/v1/connection-profiles');
  await instance.api(`/api/v1/connection-profiles/${json!.profiles[0].id}`, { method: 'PUT', body: { maxContext: 200_000 } });
}

/** One of the characters who may answer, by name; before a portrait is in, the initial stands in front of it. */
export const helper = (page: Page, name: string): Locator => help(page).getByRole('button', { name: new RegExp(`^(${name[0]}\\s*)?${name}$`) });

/** A page in the Guide's list. While a search is on, its name goes on with the words that were found. */
export const topic = (page: Page, title: string): Locator => help(page).getByRole('button', { name: new RegExp(`^${title}`) });

/** The heading of the page being read. */
export const pageTitle = (page: Page, name?: string | RegExp): Locator => help(page).getByRole('heading', { level: 1, name });

/** What was said in the conversation on show, by its words. */
export const said = (page: Page, words: string): Locator => help(page).getByRole('paragraph').filter({ hasText: words });

/** The delete controls of the past conversations: one for each. */
export const pastChats = (page: Page): Locator => help(page).getByRole('button', { name: /^Delete conversation ./ });

/**
 * Answers the next questions in the server's place, with a turn that pointed
 * to pages: the stand-in provider has no tool calls to make a real one with.
 */
export async function pointTo(page: Page, offered: string, found: Array<{ url: string; title: string }>): Promise<void> {
  const frames = [
    { kind: 'toolResult', index: 0, name: 'help_navigate', success: true, result: { url: offered } },
    { kind: 'toolResult', index: 1, name: 'help_search', success: true, result: JSON.stringify({ results: found }) },
    { kind: 'content', text: 'It is on her page.' },
  ];
  await page.route('**/api/v1/help-chats/*/messages', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''),
    });
  });
}
