/** What the Disguises specs set up through the API, and how they find the library's parts. Every name is made up. */

import { crc32, deflateSync } from 'node:zlib';

import { expect, type Locator, type Page } from '@playwright/test';

import { OPERATOR_NAME, type Instance } from '../support/harness';

export interface Kept {
  id: string;
  name: string;
  folder: string;
  imageFileId: string | null;
}

/** The disguises on one shelf (Quilltap General's unless a base address says otherwise). */
export async function kept(instance: Instance, base = '/api/v1'): Promise<Kept[]> {
  const { json } = await instance.api<{ disguises: Kept[] }>(`${base}/disguises`);
  return json?.disguises ?? [];
}

export const named = async (instance: Instance, name: string) => (await kept(instance)).find((one) => one.name === name);

/** Hang a disguise on Quilltap General's shelf, if none of that name hangs there. */
export async function hang(instance: Instance, name: string, fields: Record<string, unknown> = {}): Promise<void> {
  if (await named(instance, name)) return;
  await instance.api('/api/v1/disguises', { method: 'POST', body: { name, ...fields } });
}

/** A character of this name, made the first time it is asked for. */
export async function character(instance: Instance, name: string, fields: Record<string, unknown> = {}): Promise<string> {
  const { json } = await instance.api<{ characters: { id: string; name: string }[] }>('/api/v1/characters');
  const there = json!.characters.find((one) => one.name === name);
  if (there) return there.id;
  const made = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name, ...fields } });
  return made.json!.character.id;
}

/** A chat between the operator and one character, on the instance's own profile (the stand-in). */
export async function chatWith(instance: Instance, title: string, characterId: string): Promise<string> {
  const { json: listed } = await instance.api<{ profiles: { id: string }[] }>('/api/v1/connection-profiles');
  const { json } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title,
      participants: [
        { type: 'CHARACTER', characterId, connectionProfileId: listed!.profiles[0].id },
        { type: 'CHARACTER', characterId: await character(instance, OPERATOR_NAME), controlledBy: 'user' },
      ],
    },
  });
  return json!.chat.id;
}

/** The library, opened from the Characters page on Quilltap General's shelf. */
export async function openLibrary(page: Page): Promise<Locator> {
  await page.goto('/workspace?open=aurora');
  await page.getByRole('button', { name: 'Disguises', exact: true }).click();
  const library = page.getByRole('dialog', { name: 'Disguises', exact: true });
  await expect(library.getByText('No character can read them.')).toBeVisible();
  await expect(library.getByText('Loading…')).toBeHidden();
  return library;
}

export const row = (library: Locator, name: string): Locator =>
  library.locator('.qt-card').filter({ has: library.page().getByRole('button', { name: 'More actions' }), hasText: name });

/** Choose from the menu of a disguise's row. */
export async function choose(library: Locator, name: string, action: string): Promise<void> {
  await row(library, name).getByRole('button', { name: 'More actions' }).click();
  await library.page().getByRole('menuitem', { name: action, exact: true }).click();
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}

/** A plain red square, as a PNG. */
function square(size: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const line = Buffer.concat([Buffer.from([0]), ...Array.from({ length: size }, () => Buffer.from([150, 40, 50]))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => line)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A portrait to upload, as a file chooser takes one. */
export const PORTRAIT = { name: 'count.png', mimeType: 'image/png', buffer: square(64) };
