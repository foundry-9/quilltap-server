#!/usr/bin/env node
/**
 * axe-run: what the browser axe scripts share (`axe-gallery.mjs`, row A4;
 * `axe-shell.mjs`, row A6). It finds Playwright, opens one page of the
 * Angular app, runs axe-core with the WCAG 2.2 AA tags at rest and again for
 * each pass it is given, prints one summary line per pass and every
 * violation, and exits 1 when there is any violation, 2 when it could not run.
 *
 * Playwright is not a dependency of this repository: it is looked for here,
 * on `NODE_PATH`, in the global npm folder and beside a `playwright` command
 * on the PATH.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AXE_SOURCE = path.join(REPO_ROOT, 'node_modules', 'axe-core', 'axe.min.js');
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Stop with a message: the script could not run (not the same as "found violations"). */
function cannotRun(message) {
  console.error(`axe: ${message}`);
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

/**
 * Run the passes over one page.
 *
 * @param {object} options
 * @param {string} options.name      the script's name, for its output
 * @param {string} options.path      the page's address under the base URL
 * @param {string} options.ready     a selector that is there once the page has drawn
 * @param {{ width: number, height: number }} [options.viewport]
 * @param {{ label: string, open: Function, ready: string, close: Function }[]} options.passes
 *   the passes after the one at rest: `open` draws something, `ready` is its
 *   mark in the page, and `close` puts the page back for the next pass
 */
export async function runAxe({ name, path: pagePath, ready, viewport = { width: 1280, height: 900 }, passes }) {
  const baseUrl = (process.argv[2] ?? 'http://localhost:3000').replace(/\/+$/, '');

  /**
   * Open the page and give it axe. The source is evaluated through the
   * debugger, not added as a script element: the app's Content Security
   * Policy refuses inline scripts, and stays in force for the run.
   */
  const openPage = async (page, address) => {
    await page.goto(address, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector(ready, { timeout: 30_000 });
    await page.evaluate(axeSource);
  };

  let browser;
  try {
    browser = await chromium.launch();
  } catch (error) {
    cannotRun(`Chromium would not start (${error instanceof Error ? error.message.split('\n')[0] : error}). Run \`npx playwright install chromium\`.`);
  }

  let total = 0;
  let failedToRun = false;
  try {
    const page = await browser.newPage({ viewport });
    const address = `${baseUrl}${pagePath}`;
    console.log(`${name}: ${address} (tags: ${WCAG_TAGS.join(', ')})`);
    await openPage(page, address);

    total += await audit(page, 'at rest');
    for (const pass of passes) {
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
        await openPage(page, address);
      }
    }
  } catch (error) {
    failedToRun = true;
    console.error(`${name}: ${error instanceof Error ? error.message : error}`);
  } finally {
    await browser.close();
  }

  console.log(`${name}: ${total} violations in all${failedToRun ? '; some passes could not run' : ''}`);
  process.exit(failedToRun ? 2 : total > 0 ? 1 : 0);
}
