/** What lane L18's specs and audits share: pictures, and finding things in the Library browser. */

import { createHash } from 'node:crypto';

import type { Page } from '@playwright/test';
import sharp from 'sharp';

import { expect } from '../support/harness';
import type { Instance } from '../support/instance';

/** A plain picture of one colour, as a file to hand to an upload control. */
export async function picture(name: string, colour: string, format: 'png' | 'webp' = 'png'): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const buffer = await sharp({ create: { width: 320, height: 240, channels: 3, background: colour } }).toFormat(format).toBuffer();
  return { name, mimeType: `image/${format}`, buffer };
}

export const textFile = (name: string, text: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });

/** A character with a vault of their own. Answers the id and the vault's store id. */
export async function character(instance: Instance, name: string): Promise<{ id: string; storeId: string }> {
  const made = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name, description: 'Keeps an album.' } });
  const { id } = made.json!.character;
  const read = await instance.api<{ character: { characterDocumentMountPointId: string } }>(`/api/v1/characters/${id}`);
  return { id, storeId: read.json!.character.characterDocumentMountPointId };
}

/** File a picture in a store, without the browser. */
export async function filePicture(instance: Instance, storeId: string, path: string, colour: string): Promise<void> {
  const { buffer } = await picture(path, colour, 'webp');
  await instance.api(`/api/v1/mount-points/${storeId}/files/${path}`, {
    method: 'PUT',
    body: { content: buffer.toString('base64'), encoding: 'base64' },
  });
}

/** The paths of the files a store holds, sorted. */
export async function filesIn(instance: Instance, storeId: string): Promise<string[]> {
  const listed = await instance.api<{ files: Array<{ relativePath: string }> }>(`/api/v1/mount-points/${storeId}/files`);
  return listed.json!.files.map((file) => file.relativePath).sort();
}

export async function uploadsStore(instance: Instance): Promise<string> {
  const listed = await instance.api<{ mountPoints: Array<{ id: string; isUploadsStore?: boolean; name: string }> }>('/api/v1/mount-points');
  return listed.json!.mountPoints.find((store) => store.name === 'Quilltap Uploads')!.id;
}

/** The browser's "Upload here" control. */
export const uploadHere = (page: Page) => page.getByLabel('Upload files into this folder');

/**
 * One entry of a file's ⋮ menu, run from the keyboard. Not with the pointer:
 * on the Files tab the card under a short list covers the menu's lower
 * entries, on both UIs (`web/port/L18/divergences.md`). The list also redraws
 * once a change has been read back, which shuts an open menu, so an entry
 * that went away is looked for again.
 */
export async function chooseAction(page: Page, fileName: string, action: string): Promise<void> {
  const entry = page.getByRole('menuitem', { name: action, exact: true });
  await expect(async () => {
    if (!(await entry.isVisible())) await page.getByRole('button', { name: `Actions for ${fileName}`, exact: true }).click({ timeout: 2000 });
    await entry.press('Enter', { timeout: 2000 });
  }).toPass({ timeout: 10_000 });
}

/** Two colours no other name gives: albums holding the same bytes share the picture. */
function coloursFor(name: string): [string, string] {
  const hash = createHash('sha256').update(name).digest('hex');
  return [`#${hash.slice(0, 6)}`, `#${hash.slice(6, 12)}`];
}

/** A character whose album holds two pictures, `dawn.webp` and `dusk.webp`, that no other album holds. */
export async function characterWithAlbum(instance: Instance, name: string): Promise<{ id: string; storeId: string }> {
  const made = await character(instance, name);
  const [dawn, dusk] = coloursFor(name);
  await filePicture(instance, made.storeId, 'photos/dawn.webp', dawn);
  await filePicture(instance, made.storeId, 'photos/dusk.webp', dusk);
  return made;
}

/** Open the Photos tab on a character's album. */
export async function openAlbum(page: Page, name: string): Promise<void> {
  await page.goto('/workspace?open=photos');
  await page.getByLabel('Choose which album to show').selectOption(name);
  await expect(page.getByRole('heading', { name: `${name}’s Photos` })).toBeVisible();
}

/** The full-screen viewer showing this picture. */
export const pictureViewer = (page: Page, name: string) => page.getByRole('dialog', { name: `Image viewer: ${name}` });
