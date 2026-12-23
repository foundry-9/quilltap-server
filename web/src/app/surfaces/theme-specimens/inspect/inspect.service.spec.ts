/**
 * Inspect mode: the counterpart of the first half of
 * `__tests__/unit/components/theme-inspect/inspect-mode.test.tsx`.
 */

import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { clearBody, mount, pressKey, settle } from '../../../testing/dom';
import { button, editorBridge, fakeTheme } from '../testing';
import { InspectToggle } from './inspect-toggle';
import { InspectService } from './inspect.service';

const onPage = vi.fn();
const onEditor = vi.fn();

@Component({
  selector: 'qt-inspect-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InspectToggle],
  template: `
    <div data-inspect-ignore="">
      <qt-inspect-toggle />
      <button type="button" (click)="onEditor()">Editor button</button>
    </div>
    <div class="qt-card"><button type="button" (click)="onPage()">Page button</button></div>
    <div class="qt-alert">An alert</div>
    <p>Plain words</p>
  `,
})
class Host {
  readonly onPage = onPage;
  readonly onEditor = onEditor;
}

afterEach(() => {
  clearBody();
  document.head.replaceChildren();
  onPage.mockClear();
  onEditor.mockClear();
});

async function host() {
  const theme = fakeTheme();
  const mounted = mount(Host, [theme.provider]);
  await settle(mounted.fixture);
  return { ...mounted, theme, inspector: TestBed.inject(InspectService) };
}

const layer = () => document.querySelector('[data-testid="inspect-layer"]');
const panel = () => document.querySelector('qt-inspect-panel');

const INSPECT_EVENTS = new Set(['pointermove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'keydown']);

/** The capture listeners inspect mode adds to the window. */
function inspectCaptures(spy: MockInstance): unknown[][] {
  return spy.mock.calls.filter((call) => call[2] === true && INSPECT_EVENTS.has(call[0] as string));
}

describe('inspect mode', () => {
  it('adds its capture listeners when on and removes every one when off, leaving no attribute behind', async () => {
    const { fixture, element } = await host();
    const htmlBefore = document.documentElement.getAttributeNames().sort();
    const bodyBefore = document.body.getAttributeNames().sort();
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const toggle = button('Inspect', element);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.click();
    await settle(fixture);
    expect(button('Inspecting', element).getAttribute('aria-pressed')).toBe('true');
    expect(layer()!.textContent).toContain('Inspecting: point at anything, click to choose it. Escape stops.');
    const added = inspectCaptures(add);
    expect(new Set(added.map((c) => c[0]))).toEqual(INSPECT_EVENTS);

    // Escape turns it off.
    pressKey('Escape', document);
    await settle(fixture);
    expect(button('Inspect', element).getAttribute('aria-pressed')).toBe('false');
    const removed = inspectCaptures(remove);
    expect(removed).toHaveLength(added.length);
    for (const call of added) expect(removed.some((r) => r[0] === call[0] && r[1] === call[1])).toBe(true);
    expect(layer()).toBeNull();
    expect(document.documentElement.getAttributeNames().sort()).toEqual(htmlBefore);
    expect(document.body.getAttributeNames().sort()).toEqual(bodyBefore);
    add.mockRestore();
    remove.mockRestore();
  });

  it('swallows a click on the page and chooses the element instead; the ignored zone keeps working', async () => {
    const { fixture, element, inspector } = await host();
    // A document-level capture listener registered first (the workspace's link interceptor) must not see it either.
    const documentCapture = vi.fn();
    document.addEventListener('click', documentCapture, true);
    inspector.setActive(true);
    button('Page button', element).click();
    expect(onPage).not.toHaveBeenCalled();
    expect(documentCapture).not.toHaveBeenCalled();
    button('Editor button', element).click();
    expect(onEditor).toHaveBeenCalledTimes(1);
    await expect.poll(() => panel()?.textContent ?? '').toContain('.qt-card');
    expect(panel()!.textContent).toContain('1 level up');
    // Turned off, the page answers again, and the choice stays.
    pressKey('Escape', document);
    button('Page button', element).click();
    expect(onPage).toHaveBeenCalledTimes(1);
    await settle(fixture);
    expect(panel()).not.toBeNull();
    button('Close the inspector', layer()!).click();
    await settle(fixture);
    expect(layer()).toBeNull();
    document.removeEventListener('click', documentCapture, true);
  });

  it('names the hook under the pointer, or says there is none', async () => {
    const { element, inspector } = await host();
    inspector.setActive(true);
    const move = (target: Element) => target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    move(button('Page button', element));
    await expect.poll(() => layer()?.textContent ?? '').toMatch(/ · \.qt-card/);
    move(element.querySelector('p')!);
    await expect.poll(() => layer()?.textContent ?? '').toContain('No hook here');
    move(button('Editor button', element));
    await expect.poll(() => layer()?.querySelectorAll('[aria-hidden="true"]').length).toBe(0);
  });

  it('outlines every match on the page, and none in a stage', async () => {
    const { fixture, element, inspector } = await host();
    const stage = document.createElement('div');
    stage.setAttribute('data-specimen-stage', 'light');
    stage.innerHTML = '<div class="qt-card"></div>';
    element.appendChild(stage);
    expect(inspector.showMatches('.qt-card')).toBe(1);
    await expect.poll(() => layer()?.querySelectorAll('[aria-hidden="true"]').length).toBe(1);
    expect(inspector.showMatches('((')).toBe(0);
    inspector.clearMatches();
    await settle(fixture);
    expect(layer()).toBeNull();
  });

  it('drops the choice when its element has left the page by the next reading', async () => {
    const { fixture, element, inspector, theme } = await host();
    inspector.select(element.querySelector('.qt-alert'));
    await expect.poll(() => panel()?.textContent ?? '').toContain('.qt-alert');
    element.querySelector('.qt-alert')!.remove();
    theme.themeRevision.set(1);
    await expect.poll(() => panel()).toBeNull();
    await settle(fixture);
    expect(layer()).toBeNull();
  });

  it('opens the gallery through the editor to show a hook, which the gallery reveals once it registers', async () => {
    const { inspector } = await host();
    expect(inspector.showInGallery('qt-card')).toBe(false);
    const bridge = editorBridge();
    const unregister = inspector.registerEditor(bridge);
    expect(inspector.editor()).toBe(bridge);
    expect(inspector.showInGallery('qt-card')).toBe(true);
    expect(bridge.openGallery).toHaveBeenCalledTimes(1);
    const reveal = vi.fn();
    inspector.registerGallery({ reveal });
    await expect.poll(() => reveal.mock.calls).toEqual([['qt-card']]);
    unregister();
    expect(inspector.editor()).toBeNull();
  });

  it('wears the house default in the window’s mode', async () => {
    const { fixture, inspector, theme } = await host();
    inspector.setActive(true);
    theme.resolvedColorMode.set('dark');
    await settle(fixture);
    expect(layer()!.getAttribute('data-theme')).toBe('default');
    expect(layer()!.hasAttribute('data-inspect-ignore')).toBe(true);
    expect(layer()!.classList.contains('dark')).toBe(true);
    expect(layer()!.classList.contains('light')).toBe(false);
    inspector.setActive(false);
  });
});
