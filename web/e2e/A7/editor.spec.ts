/**
 * The rich editor in a real browser (5.0 port, row A7): what is typed in the
 * development gallery's editor, and the Markdown it then saves.
 *
 * The editor's pins and its differential test run under jsdom, where a
 * deletion and the format of the next letter are not what a browser makes
 * them. These few sequences are the check in Chromium, on the editor
 * `qt-rich-editor` mounts.
 *
 * The gallery is a development page of the Angular app only, deleted at
 * cutover; React has no such page.
 */

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test } from '../support/harness';

recordedDifference('the primitives gallery (/gallery) is a development page of the Angular app; spec 2 §9, A4');

const editor = (page: Page) => page.getByRole('textbox', { name: 'Gallery editor' });
const saved = (page: Page) => page.getByLabel('Saved Markdown');

/** Empty the editor and put the caret in it. */
async function clear(page: Page): Promise<void> {
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await expect(editor(page)).toHaveText('');
}

/**
 * Put the selection over characters `from` to `to` of the editor's text, as a
 * drag across them leaves it: each end in the text node the drag reached it
 * through, which for an end on a boundary is the node before.
 */
async function drag(page: Page, from: number, to: number): Promise<void> {
  await editor(page).evaluate(
    (root, [start, end]) => {
      const point = (offset: number): [Node, number] => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let left = offset;
        let last: Text | null = null;
        for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
          last = node;
          if (left <= node.length) return [node, left];
          left -= node.length;
        }
        return last ? [last, last.length] : [root, 0];
      };
      const [anchor, anchorOffset] = point(start);
      const [focus, focusOffset] = point(end);
      // The browser announces a new selection a moment after it is made, and
      // the editor takes the format of the next letter from that
      // announcement. A hand cannot press a key before it; a script can.
      return new Promise<void>((resolve) => {
        document.addEventListener('selectionchange', () => resolve(), { once: true });
        document.getSelection()?.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
      });
    },
    [from, to] as const,
  );
}

async function press(page: Page, key: string, times = 1): Promise<void> {
  for (let turn = 0; turn < times; turn++) await page.keyboard.press(key);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/gallery');
  await expect(editor(page)).toBeVisible();
  await clear(page);
});

test('typing Markdown shortcuts makes the formats, and they are saved as typed', async ({ page }) => {
  await page.keyboard.type('# Ledger');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- first');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second with **weight** and `code`');
  await expect(editor(page).getByRole('heading', { name: 'Ledger' })).toBeVisible();
  await expect(editor(page).getByRole('listitem')).toHaveCount(2);
  await expect(saved(page)).toHaveText('# Ledger\n- first\n- second with **weight** and `code`');
});

// What the next letter takes after a selection is deleted depends on where
// the selection's ends were, as it does in React's editor in this browser: a
// drag across the word and Shift+Arrow back over it leave them in different
// text nodes, and the letter differs with them.

test('a letter typed over a bold word dragged across stays bold', async ({ page }) => {
  await page.keyboard.type('ab **cd** ef');
  await expect(saved(page)).toHaveText('ab **cd** ef');
  await drag(page, 3, 5);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('o');
  await expect(saved(page)).toHaveText('ab **o** ef');
});

test('a letter typed over a bold word selected with Shift+Arrow from after it is plain', async ({ page }) => {
  await page.keyboard.type('ab **cd** ef');
  await expect(saved(page)).toHaveText('ab **cd** ef');
  // Back over " ef", then select "cd".
  await press(page, 'ArrowLeft', 3);
  await press(page, 'Shift+ArrowLeft', 2);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('o');
  await expect(saved(page)).toHaveText('ab o ef');
});

test('a letter typed over plain text dragged across, between two formats, stays plain', async ({ page }) => {
  await page.keyboard.type('`net`xx**bour**');
  await expect(saved(page)).toHaveText('`net`xx**bour**');
  await drag(page, 3, 5);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('o');
  await expect(saved(page)).toHaveText('`net`o**bour**');
});

test('a letter typed over that text selected with Shift+Arrow joins the code before it', async ({ page }) => {
  await page.keyboard.type('`net`xx**bour**');
  await expect(saved(page)).toHaveText('`net`xx**bour**');
  // Back over "bour", then select "xx".
  await press(page, 'ArrowLeft', 4);
  await press(page, 'Shift+ArrowLeft', 2);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('o');
  await expect(saved(page)).toHaveText('`neto`**bour**');
});

test('Backspace at a caret takes one character, and undo gives it back', async ({ page }) => {
  await page.keyboard.type('quill and tap');
  await press(page, 'Backspace', 4);
  await expect(saved(page)).toHaveText('quill and');
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(saved(page)).toHaveText('quill and tap');
});

test('Enter on an empty list item leaves the list', async ({ page }) => {
  await page.keyboard.type('- one');
  await press(page, 'Enter', 2);
  await page.keyboard.type('after');
  await expect(saved(page)).toHaveText('- one\nafter');
});

test('pasted text goes in as text, a line to a paragraph', async ({ page }) => {
  await page.keyboard.type('start ');
  await editor(page).evaluate((element) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'pasted *as it is*\nsecond line');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(saved(page)).toHaveText('start pasted *as it is*\nsecond line');
});

// --- the editor's host: an empty document, a new document, a spell disabled ---

const savedText = (page: Page) => saved(page).evaluate((element) => element.textContent);

test('Enter in an empty document, then a letter, saves a blank line and the letter', async ({ page }) => {
  await page.getByRole('button', { name: 'Empty the document' }).click();
  await editor(page).click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('x');
  await expect.poll(() => savedText(page)).toBe('\nx');
});

test('a block button works on an empty document', async ({ page }) => {
  await page.getByRole('button', { name: 'Empty the document' }).click();
  await editor(page).click();
  await page.getByRole('button', { name: 'Heading' }).click();
  await page.keyboard.type('x');
  await expect(editor(page).getByRole('heading', { name: 'x' })).toBeVisible();
  await expect.poll(() => savedText(page)).toBe('## x');
});

test('a new document does not pull the keyboard into the editor', async ({ page }) => {
  await page.keyboard.type('being written');
  await expect(saved(page)).toHaveText('being written');
  const load = page.getByRole('button', { name: 'Load the sample' });
  await load.click();
  await expect(editor(page).getByRole('heading', { name: 'The Brass Orchard' })).toBeVisible();
  await expect(load).toBeFocused();
  // Typed with the focus on the button: none of it is the document's.
  await page.keyboard.type('qqq');
  await expect(load).toBeFocused();
  await expect(editor(page)).not.toContainText('qqq');
});

test('a menu opens again after the focus came back while the editor was disabled', async ({ page }) => {
  const menu = page.getByRole('listbox');
  await page.keyboard.type(':smi');
  await expect(menu).toBeVisible();

  await saved(page).click();
  await expect(menu).toBeHidden();
  const disabled = page.getByRole('button', { name: 'Disabled' });
  await disabled.click();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
  // The click lands on an editor that cannot be edited, and is given the focus all the same.
  await editor(page).click();
  await expect(editor(page)).toBeFocused();
  await disabled.click();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true');
  await expect(editor(page)).toBeFocused();

  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' :smi');
  await expect(menu).toBeVisible();
});
