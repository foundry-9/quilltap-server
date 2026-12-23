/**
 * axe-core for the `a11y-*` projects (5.0 port, spec 2 §5.9; row A8): one
 * audit of the page as it stands, with the WCAG 2.2 AA tags, held to a table
 * of known findings.
 *
 *   await audit(page, ui, 'the unlock page at rest', KNOWN);
 *
 * A file of audits keeps one `KNOWN` table. An audit fails on a violation
 * that no row of the table covers, and on a row for its state and UI that it
 * no longer finds, so a fix fails until its row is deleted. A row never hides
 * a second finding: it names one rule and the element it is reported on. A row
 * marked `sometimes` is the one exception to "no longer finds": it covers a
 * finding that shows on one platform and not on another.
 */

import { readFileSync } from 'node:fs';

import { expect, type Page } from '@playwright/test';

import type { Ui } from './instance';

/** WCAG 2.0, 2.1 and 2.2 at levels A and AA: the bar `docs/developer/rules/frontend.md` sets. */
export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] as const;

/** One finding a file of audits knows about and has not fixed. */
export interface KnownFinding {
  /** The state it is found in: the label the audit is given, or a pattern for a finding that shows in several. */
  state: string | RegExp;
  /** The UI it is found on, or 'both'. */
  ui: Ui | 'both';
  /** axe's rule id (`color-contrast`). */
  rule: string;
  /** Matches axe's target for the element (a CSS path). */
  target: RegExp;
  /** Why it is still there, and who has it to fix. */
  reason: string;
  /**
   * Set for a finding that depends on the machine (the fonts a platform
   * measures text with, say): it is allowed where it shows and not required
   * where it does not. The reason must say what it depends on.
   */
  sometimes?: true;
}

interface Violation {
  rule: string;
  impact: string | null;
  target: string;
  help: string;
  html: string;
  /** axe's own account of the failure (the contrast ratio and colours, say). */
  why: string;
}

const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

/**
 * Wait until nothing on the page is still moving: a dialog half faded in
 * reads as low contrast. Animations that never end (a spinner) are not
 * waited for. A smooth scroll is: axe passes over what still lies under the
 * edge of a pane, such as a settings card on its way into view.
 */
async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const ending = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => undefined));
    await Promise.all(ending);

    let still = 0;
    const moved = () => (still = 0);
    document.addEventListener('scroll', moved, true);
    while (still < 5) {
      await new Promise(requestAnimationFrame);
      still += 1;
    }
    document.removeEventListener('scroll', moved, true);
  });
}

/** How often an audit is made again because something moved under it. The last one stands, whatever moved. */
const LOOKS = 5;

/**
 * Run axe over the document and return every violating element, one row each,
 * and whether anything began to move, and will come to rest, while it looked:
 * a badge that blinks because a background job has begun reads as low
 * contrast half way from one of its colours to the other.
 */
async function violationsOn(page: Page): Promise<{ found: Violation[]; moved: boolean }> {
  // Evaluated through the debugger, not added as a script element: the Angular
  // page's Content Security Policy refuses inline scripts, and stays in force.
  await page.evaluate(`if (!globalThis.axe) { ${axeSource} }`);
  const { violations, moved } = await page.evaluate(
    async (tags) => {
      const { axe } = globalThis as unknown as { axe: { run: (context: Document, options: unknown) => Promise<{ violations: Array<{ id: string; impact: string | null; help: string; nodes: Array<{ target: unknown[]; html: string; failureSummary?: string }> }> }> } };
      let moved = false;
      const look = () => (moved ||= document.getAnimations().some((animation) => animation.effect?.getComputedTiming().iterations !== Infinity));
      look();
      document.addEventListener('animationstart', look, true);
      document.addEventListener('transitionrun', look, true);
      const results = await axe.run(document, { runOnly: { type: 'tag', values: tags } });
      look();
      document.removeEventListener('animationstart', look, true);
      document.removeEventListener('transitionrun', look, true);
      return { violations: results.violations, moved };
    },
    [...WCAG_TAGS],
  );
  const found = violations.flatMap((violation) =>
    violation.nodes.map((node) => ({
      rule: violation.id,
      impact: violation.impact,
      target: node.target.map(String).join(' '),
      help: violation.help,
      html: node.html.replace(/\s+/g, ' ').slice(0, 300),
      why: (node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 400),
    })),
  );
  return { found, moved };
}

/**
 * Audit the page as it stands. `state` names what is on screen, for the
 * report and for the table's rows.
 */
export async function audit(page: Page, ui: Ui, state: string, known: readonly KnownFinding[] = []): Promise<void> {
  let found: Violation[] = [];
  for (let looks = 0, moved = true; moved && looks < LOOKS; looks += 1) {
    await settled(page);
    ({ found, moved } = await violationsOn(page));
  }
  const rows = known.filter((row) => (typeof row.state === 'string' ? row.state === state : row.state.test(state)) && (row.ui === 'both' || row.ui === ui));
  const covers = (row: KnownFinding, violation: Violation) => row.rule === violation.rule && row.target.test(violation.target);

  const fresh = found.filter((violation) => !rows.some((row) => covers(row, violation)));
  const stale = rows.filter((row) => !row.sometimes && !found.some((violation) => covers(row, violation)));

  expect(
    fresh.map((violation) => `${violation.rule} [${violation.impact}] ${violation.target}: ${violation.help} ${violation.html} ${violation.why}`),
    `axe, ${state} (${ui}): violations no row of the known-findings table covers`,
  ).toEqual([]);
  expect(
    stale.map((row) => `${row.rule} ${String(row.target)}`),
    `axe, ${state} (${ui}): rows of the known-findings table that are no longer found; delete them`,
  ).toEqual([]);
}
