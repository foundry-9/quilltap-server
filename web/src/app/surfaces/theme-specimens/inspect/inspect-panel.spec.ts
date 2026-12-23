/**
 * The inspector's panel: the counterpart of the second half of
 * `__tests__/unit/components/theme-inspect/inspect-mode.test.tsx`.
 */

import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { EditorBridge } from '@/lib/ui/theme-inspect/inspect-mode';
import { buildInspectReport, type InspectReport } from '@/lib/ui/theme-inspect/report';

import { clearBody, mount, settle } from '../../../testing/dom';
import { RESOLVED, addStyle, button, editorBridge } from '../testing';
import { InspectPanel } from './inspect-panel';

const shown = vi.fn();
const closed = vi.fn();

@Component({
  selector: 'qt-panel-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InspectPanel],
  template: `
    @if (report(); as current) {
      <qt-inspect-panel [report]="current" [editor]="editor()" [canShowInGallery]="canShow()" (shownInGallery)="shown($event)" (closed)="closed()" />
    }
  `,
})
class Host {
  readonly report = signal<InspectReport | null>(null);
  readonly editor = signal<EditorBridge | null>(null);
  readonly canShow = signal(false);
  readonly shown = shown;
  readonly closed = closed;
}

afterEach(() => {
  clearBody();
  document.head.replaceChildren();
  shown.mockClear();
  closed.mockClear();
});

/** The report for the element `select` finds in `html`, styled by `css`. */
function reportFor(html: string, css: string, select: string, resolved: typeof RESOLVED | null = RESOLVED): InspectReport {
  addStyle(css);
  const page = document.createElement('div');
  page.innerHTML = html;
  document.body.appendChild(page);
  return buildInspectReport(page.querySelector(select)!, resolved);
}

async function draw(report: InspectReport, editor: EditorBridge | null, canShow = false) {
  const mounted = mount(Host);
  mounted.fixture.componentInstance.editor.set(editor);
  mounted.fixture.componentInstance.canShow.set(canShow);
  mounted.fixture.componentInstance.report.set(report);
  await settle(mounted.fixture);
  return { ...mounted, panel: mounted.element.querySelector('aside')! };
}

const CARD_CSS = '.qt-card { background-color: var(--color-card); }';

describe('the inspector panel', () => {
  it('names a hooked element, its tokens, and links a token to its row and the hook to a new rule', async () => {
    const report = reportFor('<div class="qt-card"><span class="inner">Words</span></div>', CARD_CSS, '.inner');
    const bridge = editorBridge();
    const { fixture, panel } = await draw(report, bridge, true);
    expect(document.getElementById(panel.getAttribute('aria-labelledby')!)!.textContent).toBe('The inspector');
    expect(panel.textContent).toContain('.qt-card');
    expect(panel.textContent).toContain('this is the nearest above it, 1 level up.');
    expect(panel.textContent).not.toContain('Words');

    const row = [...panel.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Show the row for'))!;
    row.click();
    expect(bridge.goToToken).toHaveBeenCalledWith('--theme-card');

    button('Write CSS for this', panel).click();
    await settle(fixture);
    expect(bridge.writeCss).toHaveBeenCalledWith('.qt-card');
    expect(bridge.beginStylesheet).not.toHaveBeenCalled();
    expect(panel.querySelector('[role="status"]')!.textContent).toBe('A rule for .qt-card waits in the Custom CSS section.');

    button('Show in the gallery', panel).click();
    expect(shown).toHaveBeenCalledWith('qt-card');
    button('Close the inspector', panel).click();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('writes the selector chosen from those that match', async () => {
    const report = reportFor('<button class="qt-tab qt-tab-active" data-tab-kind="home"></button>', '.qt-tab { color: var(--color-foreground); }', '.qt-tab');
    const bridge = editorBridge();
    const { fixture, panel } = await draw(report, bridge);
    const select = panel.querySelector('select')!;
    expect(panel.querySelector(`label[for="${select.id}"]`)!.textContent).toBe('Selector');
    expect(select.value).toBe(report.match!.selector.selector);
    expect(panel.textContent).toContain('data-tab-kind="home"');
    select.value = '.qt-tab';
    select.dispatchEvent(new Event('change'));
    button('Write CSS for this', panel).click();
    await settle(fixture);
    expect(bridge.writeCss).toHaveBeenCalledWith('.qt-tab');
  });

  it('asks Calliope about the hook, with what styles it, from the panel', async () => {
    const bridge = editorBridge();
    const { panel } = await draw(reportFor('<div class="qt-card"></div>', CARD_CSS, '.qt-card'), bridge);
    button('Ask Calliope about this', panel).click();
    expect(bridge.askCalliope).toHaveBeenCalledTimes(1);
    const text = bridge.askCalliope.mock.calls[0][0];
    expect(text).toMatch(/^About the .* \(\.qt-card\)/);
    expect(text).toMatch(/What styles it now:\n- background-color: --theme-card/);
  });

  it('begins a stylesheet first when the draft has none, and writes nothing if it was not begun', async () => {
    const bridge = editorBridge({ hasStylesheet: false });
    bridge.beginStylesheet.mockResolvedValueOnce(false);
    const { fixture, panel } = await draw(reportFor('<div class="qt-card"></div>', CARD_CSS, '.qt-card'), bridge);
    const label = 'Begin a stylesheet and write CSS for this';
    button(label, panel).click();
    await settle(fixture);
    expect(bridge.writeCss).not.toHaveBeenCalled();
    button(label, panel).click();
    await settle(fixture);
    expect(bridge.beginStylesheet).toHaveBeenCalledTimes(2);
    expect(bridge.writeCss).toHaveBeenCalledWith('.qt-card');
  });

  it('says so when nothing is hooked, and offers no editor links without a draft', async () => {
    const { panel } = await draw(reportFor('<div class="plain"></div>', '.plain { color: var(--color-foreground); }', '.plain', null), null);
    expect(panel.textContent).toContain('What you chose carries no hook, and nothing above it does either. Its tokens are below all the same.');
    expect(panel.textContent).toContain('Where each comes from is shown once a draft is open in the Atelier.');
    expect([...panel.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Move the inspector to the left', 'Close the inspector']);
  });

  it('offers no hand-off to Calliope without a draft, and says how to get one', async () => {
    const { panel } = await draw(reportFor('<div class="qt-card"></div>', CARD_CSS, '.qt-card', null), null);
    expect(() => button('Ask Calliope about this', panel)).toThrow();
    expect(button('Write CSS for this', panel).disabled).toBe(true);
    expect(panel.textContent).toContain('Open a draft in the Atelier to write CSS or change a token from here.');
  });

  it('shows what changes on hover', async () => {
    const report = reportFor('<div class="qt-card"></div>', `${CARD_CSS} .qt-card:hover { border-color: var(--color-primary); }`, '.qt-card');
    const { panel } = await draw(report, editorBridge());
    expect([...panel.querySelectorAll('summary')].map((s) => s.textContent)).toEqual(['On hover']);
  });

  it('lists the theme’s own rules and marks a property they set', async () => {
    const base = reportFor('<div class="qt-card"></div>', CARD_CSS, '.qt-card');
    const custom: InspectReport = {
      ...base,
      base: base.base.map((g) => ({ ...g, uses: g.uses.map((u) => ({ ...u, fromCustomCss: true })) })),
      customRules: [
        { selector: '.qt-card', declarations: [{ property: 'background-color', value: 'var(--color-card)', important: false }], origin: 'theme-custom', layer: null, order: 0, state: 'hover', source: 'theme' },
      ],
    };
    const { panel } = await draw(custom, editorBridge());
    expect(panel.querySelector('section[aria-label="Your own CSS that applies"] li')!.textContent).toBe('.qt-card (on hover)');
    expect(panel.querySelector('.qt-badge-info')!.textContent).toBe('your own CSS');
  });

  it('moves to the other side of the window', async () => {
    const { fixture, panel } = await draw(reportFor('<div class="qt-card"></div>', CARD_CSS, '.qt-card'), null);
    expect(panel.style.right).toBe('1rem');
    button('Move the inspector to the left', panel).click();
    await settle(fixture);
    expect(panel.style.left).toBe('1rem');
    expect(panel.style.right).toBe('');
    expect(button('Move the inspector to the right', panel)).toBeTruthy();
  });
});
