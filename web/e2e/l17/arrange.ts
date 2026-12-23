/** What the Prospero specs set up through the API: projects, characters, stores and chats. Every name is made up. */

import { expect, type Locator, type Page } from '@playwright/test';

import { OPERATOR_NAME, type Instance } from '../support/harness';

export async function makeProject(instance: Instance, name: string, fields: Record<string, unknown> = {}): Promise<string> {
  const { json } = await instance.api<{ project: { id: string } }>('/api/v1/projects', { method: 'POST', body: { name } });
  const { id } = json!.project;
  if (Object.keys(fields).length > 0) await instance.api(`/api/v1/projects/${id}`, { method: 'PUT', body: fields });
  return id;
}

export async function makeCharacter(instance: Instance, name: string): Promise<string> {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name } });
  return json!.character.id;
}

export async function makeStore(instance: Instance, name: string): Promise<string> {
  const { json } = await instance.api<{ mountPoint: { id: string } }>('/api/v1/mount-points', {
    method: 'POST',
    body: { name, mountType: 'database' },
  });
  return json!.mountPoint.id;
}

/** A chat in a project between the operator and one character, on the instance's own connection profile (the stand-in). */
export async function makeProjectChat(instance: Instance, projectId: string, title: string, characterId: string): Promise<string> {
  const { json: listed } = await instance.api<{ profiles: Array<{ id: string }> }>('/api/v1/connection-profiles');
  const connectionProfileId = listed!.profiles[0].id;
  const { json: cast } = await instance.api<{ characters: Array<{ id: string; name: string }> }>('/api/v1/characters');
  const operator = cast!.characters.find((one) => one.name === OPERATOR_NAME)!;
  const { json } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title,
      projectId,
      participants: [
        { type: 'CHARACTER', characterId, connectionProfileId },
        { type: 'CHARACTER', characterId: operator.id, controlledBy: 'user' },
      ],
    },
  });
  return json!.chat.id;
}

/** What the server holds for a project. */
export async function projectRecord(instance: Instance, id: string): Promise<Record<string, unknown>> {
  const { json } = await instance.api<{ project: Record<string, unknown> }>(`/api/v1/projects/${id}`);
  return json!.project;
}

/** Open the Projects tab by its address and wait for the list. */
export async function openList(page: Page): Promise<void> {
  await page.goto('/workspace?open=prospero');
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
}

/** Open one project by its address and wait for its page. */
export async function openProject(page: Page, id: string, name: string): Promise<void> {
  await page.goto(`/prospero/${id}`);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/** The project's card on the list. */
export function cardOf(page: Page, name: string): Locator {
  return page.locator('.qt-entity-card').filter({ has: page.getByRole('heading', { level: 2, name }) });
}

/** The head of a card on a project's page: the button that opens and shuts it. */
export function cardHead(page: Page, title: string): Locator {
  return page.locator('.qt-collapsible-card-header').filter({ has: page.getByRole('heading', { level: 3, name: title }) });
}

/** A card on a project's page, whole. */
export function pageCard(page: Page, title: string | RegExp): Locator {
  return page.locator('.qt-collapsible-card').filter({ has: page.getByRole('heading', { level: 3, name: title, ...(typeof title === 'string' && { exact: true }) }) });
}

/**
 * Open a card on a project's page, whichever way the visit left it. A first
 * visit is meant to open every card; React does so only sometimes, since the
 * render that reads "visited" also writes it and may be run twice.
 */
export async function openCard(page: Page, title: string | RegExp): Promise<Locator> {
  const card = pageCard(page, title);
  const head = card.locator('.qt-collapsible-card-header');
  await expect(head).toBeVisible();
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  return card;
}
