/**
 * What lane L24's specs share: things to back up and export, the cards and
 * their dialogs, what a screen sent, and what an instance holds afterwards.
 * Every name is made up.
 */

import { readFile } from 'node:fs/promises';

import type { Download, Locator, Page } from '@playwright/test';

import { expect, OPERATOR_NAME, type Instance } from '../support/harness';

// ---------------------------------------------------------------------------
// Arranging, through the API
// ---------------------------------------------------------------------------

export async function makeCharacter(instance: Instance, name: string, description = 'Keeps the lamps.'): Promise<string> {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name, description } });
  return json!.character.id;
}

export async function archiveCharacter(instance: Instance, id: string): Promise<void> {
  await instance.api(`/api/v1/characters/${id}?action=archive`, { method: 'POST' });
}

export async function makeTag(instance: Instance, name: string): Promise<string> {
  const { json } = await instance.api<{ tag: { id: string } }>('/api/v1/tags', { method: 'POST', body: { name } });
  return json!.tag.id;
}

export async function makeMemory(instance: Instance, characterId: string, content: string): Promise<void> {
  // A new instance refuses a memory (502) until it has fitted its own word index, a moment after it starts.
  await expect(async () => {
    await instance.api('/api/v1/memories', { method: 'POST', body: { characterId, content, summary: content } });
  }).toPass({ timeout: 30_000 });
}

export async function makeChat(instance: Instance, title: string, characterId: string): Promise<string> {
  const { json: listed } = await instance.api<{ profiles: Array<{ id: string }> }>('/api/v1/connection-profiles');
  const { json: cast } = await instance.api<{ characters: Array<{ id: string; name: string }> }>('/api/v1/characters');
  const operator = cast!.characters.find((one) => one.name === OPERATOR_NAME)!;
  const { json } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title,
      participants: [
        { type: 'CHARACTER', characterId, connectionProfileId: listed!.profiles[0].id },
        { type: 'CHARACTER', characterId: operator.id, controlledBy: 'user' },
      ],
    },
  });
  return json!.chat.id;
}

/** The store the operator's own uploads go to. */
export async function uploadsStore(instance: Instance): Promise<string> {
  const { json } = await instance.api<{ mountPoints: Array<{ id: string; name: string }> }>('/api/v1/mount-points');
  return json!.mountPoints.find((store) => store.name === 'Quilltap Uploads')!.id;
}

export async function fileText(instance: Instance, storeId: string, path: string, content: string): Promise<void> {
  await instance.api(`/api/v1/mount-points/${storeId}/files/${path}`, { method: 'PUT', body: { content, force: true } });
}

// ---------------------------------------------------------------------------
// What an instance holds
// ---------------------------------------------------------------------------

/** Everything the lane's flows could add, change or take away, in an order that does not vary. */
export interface Holdings {
  /** id → name and description. */
  characters: Record<string, string>;
  /** id → title. */
  chats: Record<string, string>;
  tags: Record<string, string>;
  profiles: Record<string, string>;
  /** The operator's uploads: path → the file as the API reads it out (its words, its hash, its time). */
  uploads: Record<string, string>;
  /** Archived characters' bundles, by id. */
  bundles: string[];
  /** Character id → its memories' words. */
  memories: Record<string, string[]>;
}

const byId = <T extends { id: string }>(rows: T[], say: (row: T) => string): Record<string, string> =>
  Object.fromEntries(rows.map((row) => [row.id, say(row)] as const).sort(([a], [b]) => a.localeCompare(b)));

export async function holdings(instance: Instance): Promise<Holdings> {
  const read = async <T>(path: string): Promise<T> => (await instance.api<T>(path)).json!;
  const { characters } = await read<{ characters: Array<{ id: string; name: string }> }>('/api/v1/characters?archived=include');
  const told: Array<{ id: string; words: string }> = [];
  const memories: Record<string, string[]> = {};
  for (const { id } of characters) {
    const { character } = await read<{ character: { name: string; description?: string } }>(`/api/v1/characters/${id}`);
    told.push({ id, words: `${character.name}: ${character.description ?? ''}` });
    const kept = await read<{ memories: Array<{ content: string }> }>(`/api/v1/memories?characterId=${id}`);
    if (kept.memories.length > 0) memories[id] = kept.memories.map((memory) => memory.content).sort();
  }
  const { chats } = await read<{ chats: Array<{ id: string; title: string }> }>('/api/v1/chats');
  const { tags } = await read<{ tags: Array<{ id: string; name: string }> }>('/api/v1/tags');
  const { profiles } = await read<{ profiles: Array<{ id: string; name: string }> }>('/api/v1/connection-profiles');
  const { files: bundles } = await read<{ files: Array<{ id: string }> }>('/api/v1/files?category=ARCHIVE');
  const store = await uploadsStore(instance);
  const { files } = await read<{ files: Array<{ relativePath: string }> }>(`/api/v1/mount-points/${store}/files`);
  const uploads: Record<string, string> = {};
  for (const path of files.map((file) => file.relativePath).sort()) {
    uploads[path] = (await instance.api(`/api/v1/mount-points/${store}/files/${path}`)).text;
  }
  return {
    characters: byId(told, (row) => row.words),
    chats: byId(chats, (row) => row.title),
    tags: byId(tags, (row) => row.name),
    profiles: byId(profiles, (row) => row.name),
    uploads,
    bundles: bundles.map((bundle) => bundle.id).sort(),
    memories: Object.fromEntries(Object.entries(memories).sort(([a], [b]) => a.localeCompare(b))),
  };
}

/** How many things of a kind go by each name. */
export function tally(named: Record<string, string>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of Object.values(named).sort()) counts[name] = (counts[name] ?? 0) + 1;
  return counts;
}

// ---------------------------------------------------------------------------
// The screens
// ---------------------------------------------------------------------------

export async function openCard(page: Page, card: 'backup-restore' | 'import-export', baseUrl = ''): Promise<void> {
  await page.goto(`${baseUrl}/settings?section=${card}`);
  await expect(page.getByRole('button', { name: card === 'backup-restore' ? 'Create Backup' : 'Export Data' })).toBeVisible();
}

export type Wizard = 'Create Backup' | 'Restore Backup' | 'Export Data' | 'Import Data';

export const wizard = (page: Page, title: Wizard): Locator => page.getByRole('dialog', { name: title });

/** The wizard's own button: `Next`, `Back`, `Cancel`, `Start Restore`. */
export const press = (dialog: Locator, name: string) => dialog.getByRole('button', { name, exact: true }).click();

/** Hand a file to a wizard's drop zone, through its browse dialog. */
export async function browse(page: Page, dialog: Locator, file: { name: string; buffer: Buffer }): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /press to (browse|choose another)/i }).click();
  await (await chooser).setFiles({ ...file, mimeType: 'application/octet-stream' });
}

export async function bytesOf(download: Download): Promise<Buffer> {
  return readFile(await download.path());
}

// ---------------------------------------------------------------------------
// What a screen sent
// ---------------------------------------------------------------------------

export interface Sent {
  /** The address after `/api/v1/system/`: `restore?action=preview`. */
  to: string;
  /** The JSON body, or an import form's `options`. Undefined for a file alone. */
  said: unknown;
}

/** Every POST to the backup, restore and tools routes from here on. */
export function watchPosts(page: Page): Sent[] {
  const sent: Sent[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() !== 'POST' || !/^\/api\/v1\/system\/(backup|restore|tools)$/.test(url.pathname)) return;
    const to = `${url.pathname.slice('/api/v1/system/'.length)}${url.search}`;
    const type = request.headers()['content-type'] ?? '';
    const body = request.postData() ?? '';
    let said: unknown;
    if (type.startsWith('application/json')) said = JSON.parse(body);
    else if (type.startsWith('multipart/form-data')) {
      const options = /name="options"\r\n\r\n([^\r]*)\r\n/.exec(body)?.[1];
      said = options === undefined ? undefined : JSON.parse(options);
    }
    sent.push({ to, said });
  });
  return sent;
}

/** A backup or an export made without the browser, for a spec that is about what comes after. */
export async function madeByApi(instance: Instance, what: 'backup' | 'characters'): Promise<Buffer> {
  if (what === 'backup') {
    const { json } = await instance.api<{ backupId: string }>('/api/v1/system/backup', { method: 'POST', body: {} });
    return Buffer.from(await (await fetch(`${instance.baseUrl}/api/v1/system/backup/${json!.backupId}`)).arrayBuffer());
  }
  const { text } = await instance.api('/api/v1/system/tools?action=export', {
    method: 'POST',
    body: { type: 'characters', scope: 'all', includeMemories: true },
  });
  return Buffer.from(text);
}
