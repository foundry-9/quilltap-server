#!/usr/bin/env node
/**
 * axe-gallery: run axe-core over the primitives gallery in a real browser
 * (5.0 port, row A4). The jsdom spec beside the gallery
 * (`web/src/app/ui/gallery/primitives-gallery.spec.ts`) is the committed
 * proof; this adds what jsdom cannot do: layout, paint and so colour contrast.
 *
 *   node web/scripts/axe-gallery.mjs [base-url]      (default http://localhost:3000)
 *
 * It needs a Quilltap server answering pages with the Angular app
 * (`QUILLTAP_UI=angular`, see docs/developer/DEVELOPMENT.md), and Playwright
 * with its Chromium. Playwright is not a dependency of this repository: the
 * script looks for it here, on `NODE_PATH`, in the global npm folder and
 * beside a `playwright` command on the PATH.
 *
 * It opens `<base-url>/?gallery`, runs axe with the WCAG 2.2 AA tags at rest
 * and again with each overlay open (the gallery's buttons carry stable
 * `data-testid`s), prints one summary line per pass and every violation, and
 * exits 1 when there is any violation, 2 when it could not run.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AXE_SOURCE = path.join(REPO_ROOT, 'node_modules', 'axe-core', 'axe.min.js');
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const baseUrl = (process.argv[2] ?? 'http://localhost:3000').replace(/\/+$/, '');

/** Stop with a message: the script could not run (not the same as "found violations"). */
function cannotRun(message) {
  console.error(`axe-gallery: ${message}`);
  process.exit(2);
}

/** Folders that may hold a `playwright` package, nearest first. */
function playwrightHomes() {
  const homes = [REPO_ROOT];
  for (const entry of (process.env.NODE_PATH ?? '').split(path.delimiter)) {
    if (entry) homes.push(path.dirname(entry));
  }
  try {
    homes.push(path.dirname(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()));
  } catch {
    // No npm on the PATH: the other places still count.
  }
  // A `playwright` command on the PATH is a link into its package: <home>/node_modules/playwright/cli.js.
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const command = path.join(dir, 'playwright');
    if (!dir || !existsSync(command)) continue;
    try {
      homes.push(path.resolve(path.dirname(realpathSync(command)), '..', '..'));
    } catch {
      // A dangling link: skip it.
    }
  }
  return homes;
}

function loadPlaywright() {
  for (const home of playwrightHomes()) {
    try {
      return createRequire(path.join(home, 'noop.js'))('playwright');
    } catch {
      // Not there: try the next place.
    }
  }
  return cannotRun(
    'Playwright was not found. It is not a dependency of this repository; have it available some other way ' +
      '(`npm install -g playwright && npx playwright install chromium`, or set NODE_PATH to a folder that holds it) and run again.',
  );
}

if (!existsSync(AXE_SOURCE)) cannotRun(`axe-core is not installed (${AXE_SOURCE}); run npm install.`);

const { chromium } = loadPlaywright();
const axeSource = readFileSync(AXE_SOURCE, 'utf8');

/**
 * Open the gallery and give the page axe. The source is evaluated through the
 * debugger, not added as a script element: the app's Content Security Policy
 * refuses inline scripts, and stays in force for the run.
 */
async function openGallery(page, address) {
  await page.goto(address, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('qt-primitives-gallery [data-testid="primitives-gallery"]', { timeout: 30_000 });
  await page.evaluate(axeSource);
}

/**
 * The passes after the one at rest. `open` draws the overlay, `ready` is its
 * mark in the page, and `close` puts the page back for the next pass.
 */
const pressEscape = async (page) => page.keyboard.press('Escape');
const click = (testId) => async (page) => page.click(`[data-testid="${testId}"]`);
const PASSES = [
  { label: 'modal open', open: click('gallery-open-modal'), ready: '[data-testid="gallery-modal"]', close: pressEscape },
  { label: 'wizard modal open', open: click('gallery-open-wizard'), ready: '.qt-dialog[role="dialog"]', close: pressEscape },
  { label: 'memory cascade dialog open', open: click('gallery-open-memory-cascade'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  {
    label: 'floating dialog open',
    open: click('gallery-open-floating'),
    ready: '.qt-floating-dialog',
    close: async (page) => page.click('.qt-floating-dialog-close'),
  },
  {
    label: 'slide-over panel open',
    open: click('gallery-open-slide-over'),
    ready: '.qt-slide-over-panel[data-open="true"]',
    close: async (page) => page.click('.qt-slide-over-panel[data-open="true"] button[aria-label="Close panel"]'),
  },
  { label: 'delete-confirm popover open', open: click('gallery-open-popover'), ready: '.qt-popover[role="alertdialog"]', close: pressEscape },
  { label: 'an alert open', open: click('gallery-open-alert'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  { label: 'an alert with buttons open', open: click('gallery-open-alert-buttons'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  { label: 'a confirmation open', open: click('gallery-open-confirm'), ready: '.qt-dialog[role="alertdialog"]', close: pressEscape },
  {
    label: 'a destructive confirmation open',
    open: click('gallery-open-confirm-danger'),
    ready: '.qt-dialog[role="alertdialog"] .qt-button-destructive',
    close: pressEscape,
  },
  { label: 'a prompt open', open: click('gallery-open-prompt'), ready: '.qt-dialog[role="dialog"] input', close: pressEscape },
  {
    label: 'four toasts showing',
    open: async (page) => {
      for (const kind of ['success', 'info', 'warning', 'error']) await page.click(`[data-testid="gallery-toast-${kind}"]`);
    },
    ready: '[data-toast-id] .qt-toast-action',
    // Pressed in the page, all at once: a toast that times out between being found and being clicked would stall a click from here.
    close: async (page) =>
      page.evaluate(() => {
        for (const button of document.querySelectorAll('[data-toast-id] .qt-toast-close')) button.click();
      }),
  },
  {
    label: 'typeahead menu open',
    open: async (page) => {
      // The menu is fixed to the window beside its field: with the field scrolled away it is off screen, and axe
      // (rightly) skips what cannot be seen. Filling a field does not scroll to it, so this does.
      await page.locator('#gallery-emoji').scrollIntoViewIfNeeded();
      await page.fill('#gallery-emoji', '');
      await page.type('#gallery-emoji', ':lan');
    },
    ready: '.qt-typeahead-menu[role="listbox"] [role="option"]',
    close: pressEscape,
  },
  {
    label: 'tooltip showing',
    open: async (page) => page.focus('button[aria-label="Copy the example text"]'),
    ready: '.qt-tooltip[role="tooltip"]',
    close: pressEscape,
  },
  {
    label: 'pane dialog open',
    open: async (page) => {
      await page.click('[data-testid="gallery-open-pane"]');
      await page.click('[data-testid="gallery-open-pane-modal"]');
    },
    ready: 'qt-pane-dialog-host [data-qt-modal]',
    close: async (page) => {
      await page.keyboard.press('Escape');
      await page.click('[data-testid="gallery-open-pane"]');
    },
  },
];

async function audit(page, label) {
  // Let an opening animation finish: a half-faded dialog reads as low contrast.
  await page.waitForTimeout(400);
  const results = await page.evaluate(
    (tags) => globalThis.axe.run(document, { runOnly: { type: 'tag', values: tags } }),
    WCAG_TAGS,
  );
  const count = results.violations.reduce((sum, violation) => sum + violation.nodes.length, 0);
  // "Incomplete" is axe saying it could not decide (a background it cannot read, say): named, never counted as a pass.
  const undecided = results.incomplete.map((rule) => `${rule.id} ×${rule.nodes.length}`).join(', ');
  console.log(
    `axe: ${label} — ${count} violations in ${results.violations.length} rules, ${results.passes.length} passes` +
      (undecided ? `, undecided: ${undecided}` : ''),
  );
  for (const violation of results.violations) {
    for (const node of violation.nodes) {
      console.log(`  ${violation.id} [${violation.impact}] ${node.target.join(' ')}`);
      console.log(`    ${violation.help} (${violation.helpUrl})`);
      console.log(`    ${node.html.replace(/\s+/g, ' ').slice(0, 300)}`);
      const detail = (node.failureSummary ?? '').split('\n').slice(1).map((line) => line.trim()).filter(Boolean).join('; ');
      if (detail) console.log(`    ${detail}`);
    }
  }
  return count;
}

let browser;
try {
  browser = await chromium.launch();
} catch (error) {
  cannotRun(`Chromium would not start (${error instanceof Error ? error.message.split('\n')[0] : error}). Run \`npx playwright install chromium\`.`);
}

let total = 0;
let failedToRun = false;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const address = `${baseUrl}/?gallery`;
  console.log(`axe-gallery: ${address} (tags: ${WCAG_TAGS.join(', ')})`);
  await openGallery(page, address);

  total += await audit(page, 'at rest');
  for (const pass of PASSES) {
    try {
      await pass.open(page);
      await page.waitForSelector(pass.ready, { timeout: 10_000 });
      total += await audit(page, pass.label);
      await pass.close(page);
      await page.waitForTimeout(300);
    } catch (error) {
      failedToRun = true;
      console.log(`axe: ${pass.label} — could not run: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
      // Start the next pass from a clean page.
      await openGallery(page, address);
    }
  }
} catch (error) {
  failedToRun = true;
  console.error(`axe-gallery: ${error instanceof Error ? error.message : error}`);
} finally {
  await browser.close();
}

console.log(`axe-gallery: ${total} violations in all${failedToRun ? '; some passes could not run' : ''}`);
process.exit(failedToRun ? 2 : total > 0 ? 1 : 0);
