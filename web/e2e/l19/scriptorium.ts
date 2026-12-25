/** What lane L19's specs and audits share: stores made through the API, files to preview, and finding things in the Scriptorium. */

import type { Page } from '@playwright/test';

import { expect } from '../support/harness';
import type { Instance } from '../support/instance';

export interface StoreRow {
  id: string;
  name: string;
  mountType: string;
  basePath: string;
  enabled: boolean;
}

export async function stores(instance: Instance): Promise<StoreRow[]> {
  const { json } = await instance.api<{ mountPoints: StoreRow[] }>('/api/v1/mount-points');
  return json!.mountPoints;
}

/** A store, made without the browser; kept in the database unless given a folder. */
export async function makeStore(instance: Instance, name: string, basePath = ''): Promise<string> {
  const { json } = await instance.api<{ mountPoint: { id: string } }>('/api/v1/mount-points', {
    method: 'POST',
    body: { name, basePath, mountType: basePath ? 'filesystem' : 'database', ...(basePath ? { includePatterns: ['*.md'], excludePatterns: ['.git'] } : {}) },
  });
  return json!.mountPoint.id;
}

export async function openScriptorium(page: Page): Promise<void> {
  await page.goto('/workspace?open=scriptorium');
  await expect(page.getByRole('heading', { level: 1, name: /Scriptorium/ })).toBeVisible();
}

/** The card of the store with this name. */
export const cardOf = (page: Page, name: string) =>
  page.locator('.qt-entity-card').filter({ has: page.getByRole('button', { name, exact: true }) });

/** The page of the store with this name. */
export async function openStore(page: Page, name: string): Promise<void> {
  await cardOf(page, name).getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

export const markdownFile = (name: string, text: string) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) });

/** A PDF with one line of words on each page, written out by hand. */
export function pdfFile(name: string, pages: readonly string[]) {
  const pageId = (index: number) => 4 + index * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((words, i) => {
      const drawing = `BT /F1 24 Tf 40 120 Td (${words}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 240] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId(i) + 1} 0 R >>`,
        `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
      ];
    }),
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const table = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(text, 'latin1') };
}
