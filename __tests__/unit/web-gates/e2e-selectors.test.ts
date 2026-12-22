/**
 * Self-test of the end-to-end selector gate (5.0 port, spec 2 §5.9): a spec
 * finds elements by role, accessible name or catalogued theme hook. The rule
 * is tried in-process on selectors, then the gate's own entry point is run on
 * a temporary folder holding a violation, so the exit status and the message
 * `npm run lint` would show are what is tested.
 *
 *   web/scripts/check-e2e-selectors.ts   web/scripts/lib/e2e-selectors.ts
 */

import { e2eSelectorFindings, selectorProblems } from '../../../web/scripts/lib/e2e-selectors'
import { runGate, withPlantedFiles } from '../../helpers/web-gate'

describe('what a selector may name', () => {
  it.each([
    '.qt-tab',
    '.qt-tab .qt-tab-close',
    '.qt-dialog[role="dialog"]',
    '.qt-slide-over-panel:not([inert])',
    '.qt-left-sidebar[data-drawer]',
    '.qt-tab[aria-selected="true"]',
    '[data-qt-modal]',
  ])('allows %s', (selector) => {
    expect(selectorProblems(selector)).toEqual([])
  })

  it.each([
    ['qt-modal', 'names the element <qt-modal>, which only one framework writes'],
    ['.qt-tab button', 'names the element <button>; select by role'],
    ['.flex.items-center', 'names the class "flex", which is not a hook'],
    ['.qt-no-such-hook-anywhere', 'names the class "qt-no-such-hook-anywhere"'],
    ['#__next', 'names the id "__next"'],
    ['[_ngcontent-ng-c12]', 'names the attribute "_ngcontent-ng-c12"'],
    ['[data-testid="save"]', 'names the attribute "data-testid"'],
    ['[class*="tab"]', 'names the attribute "class"'],
    ['xpath=//div', 'uses the "xpath=" engine'],
    ['//div[@id="x"]', 'uses the XPath engine'],
    ['text=Save', 'uses the "text=" engine'],
    ['.qt-tab-${kind}', 'is built from pieces'],
  ])('refuses %s', (selector, why) => {
    expect(selectorProblems(selector).join('\n')).toContain(why)
  })

  it('refuses a value the catalogue does not list for a closed attribute', () => {
    expect(selectorProblems('.qt-left-sidebar[data-drawer="no-such-value-anywhere"]').join('\n')).toMatch(/names the attribute|does not list/)
  })
})

describe('reading a spec', () => {
  const spec = [
    "import { test } from '../support/harness'",
    '',
    "test('planted', async ({ page }) => {",
    "  await page.getByRole('button', { name: 'Save' }).click()",
    "  await page.locator('.qt-tab').first().click()",
    "  await page.locator('app-root .tab-strip').click()",
    "  await page.getByTestId('save').click()",
    "  await page.evaluate(() => document.querySelector('#main'))",
    '})',
    '',
  ].join('\n')

  it('reports each bad selector with its line, and nothing for a role or a hook', () => {
    const findings = e2eSelectorFindings([{ path: 'web/e2e/planted/planted.spec.ts', content: spec }])
    expect(findings.map((finding) => finding.line)).toEqual([6, 6, 7, 8])
    expect(findings[0].message).toContain('"tab-strip"')
    expect(findings[1].message).toContain('<app-root>')
    expect(findings[2].message).toContain('getByTestId')
    expect(findings[3].message).toContain('"main"')
  })

  it('the gate fails on a planted spec and passes once it selects by role and hook', () => {
    withPlantedFiles({ 'planted/planted.spec.ts': spec }, (root) => {
      const run = runGate('web/scripts/check-e2e-selectors.ts', ['--e2e-root', root])
      expect(run.status).toBe(1)
      expect(run.output).toContain('app/planted/planted.spec.ts:6')
      expect(run.output).toContain('which only one framework writes')
    })
    const good = spec.split('\n').filter((_, index) => index < 5 || index > 7).join('\n')
    withPlantedFiles({ 'planted/planted.spec.ts': good }, (root) => {
      expect(runGate('web/scripts/check-e2e-selectors.ts', ['--e2e-root', root]).status).toBe(0)
    })
  })

  it('passes on the harness as it stands', () => {
    expect(runGate('web/scripts/check-e2e-selectors.ts').status).toBe(0)
  })
})
