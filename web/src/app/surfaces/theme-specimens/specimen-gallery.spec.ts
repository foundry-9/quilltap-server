import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import type { HookDef } from '@/lib/themes/hooks';

import { clearBody, mount, settle } from '../../testing/dom';
import { HookSpecimen, type GalleryMode, type StageTheme } from './hook-specimen';
import { InspectService } from './inspect/inspect.service';
import { SpecimenGallery } from './specimen-gallery';
import { button, fakeTheme } from './testing';

@Component({
  selector: 'qt-gallery-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SpecimenGallery],
  template: `
    <qt-specimen-gallery [query]="query()" [modes]="modes()" [stage]="stage()" idPrefix="g" />
    <p class="qt-tooltip">On the page</p>
  `,
})
class GalleryHost {
  readonly query = signal('qt-tooltip');
  readonly modes = signal<GalleryMode[]>(['light']);
  readonly stage = signal<StageTheme>({ themeId: 'default', choiceAttributes: {} });
}

@Component({
  selector: 'qt-undrawn-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HookSpecimen],
  template: `<qt-hook-specimen [hook]="hook" [specimen]="undefined" [modes]="['light']" [stage]="{ themeId: 'default', choiceAttributes: {} }" />`,
})
class UndrawnHost {
  readonly hook: HookDef = { className: 'qt-invented', label: 'An invented hook', surface: 'common', since: 1 };
}

afterEach(clearBody);

const article = (root: ParentNode, className: string) => root.querySelector(`[data-specimen-for="${className}"]`)!;

async function gallery() {
  const mounted = mount(GalleryHost, [fakeTheme().provider]);
  await settle(mounted.fixture);
  return mounted;
}

describe('the specimen gallery', () => {
  it('names a hook, its class and what its specimen is, and lists its instances', async () => {
    const { element } = await gallery();
    const tooltip = article(element, 'qt-tooltip');
    expect(tooltip.getAttribute('role')).toBe('article');
    const heading = tooltip.querySelector('h3')!;
    expect(tooltip.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(heading.id).toBe('specimen-qt-tooltip');
    expect(tooltip.textContent).toContain('.qt-tooltip');
    expect(tooltip.textContent).toContain('Markup');
    expect(tooltip.textContent).toContain('Drawn in place: in the app it appears on hover or focus.');
    expect(tooltip.querySelector('ul')!.getAttribute('aria-label')).toBe(`${heading.textContent}: instances`);
    expect(tooltip.querySelector('[data-specimen-instance="base"]')!.textContent).toContain('As it stands');
  });

  it('says which specimens are the real component', async () => {
    const { fixture, element } = await gallery();
    fixture.componentInstance.query.set('qt-empty-state-title');
    await settle(fixture);
    expect(article(element, 'qt-empty-state-title').textContent).toContain('The real EmptyState');
  });

  it('writes its apostrophes as people read them', async () => {
    const { fixture, element } = await gallery();
    fixture.componentInstance.query.set('qt-settings-lens-banner');
    await settle(fixture);
    expect(article(element, 'qt-settings-lens-banner').textContent).toContain('Seen through the Lantern’s eyes. (A specimen lens.)');
    fixture.componentInstance.query.set('qt-character-card-popover');
    await settle(fixture);
    expect(article(element, 'qt-character-card-popover').textContent).toContain('Open Miss Specimen’s page');
  });

  it('groups by surface, narrows with the search and says when nothing answers', async () => {
    const { fixture, element } = await gallery();
    const section = element.querySelector('section[id^="g-surface-"]')!;
    expect(section.getAttribute('aria-labelledby')).toBe(section.querySelector('h2')!.id);
    fixture.componentInstance.query.set('zzz-nothing');
    await settle(fixture);
    expect(element.querySelector('[data-specimen-for]')).toBeNull();
    expect(element.textContent).toContain('No hook answers to that description.');
  });

  it('draws light and dark side by side, and wears the shown theme and its choices', async () => {
    const { fixture, element } = await gallery();
    fixture.componentInstance.modes.set(['light', 'dark']);
    fixture.componentInstance.stage.set({ themeId: 'invented-theme', choiceAttributes: { 'data-qt-density': 'compact' } });
    await settle(fixture);
    const stages = [...article(element, 'qt-tooltip').querySelectorAll('[data-specimen-instance="base"] [data-specimen-stage]')];
    expect(stages.map((s) => s.getAttribute('data-specimen-stage'))).toEqual(['light', 'dark']);
    expect(stages.map((s) => s.classList.contains('dark'))).toEqual([false, true]);
    for (const stage of stages) {
      expect(stage.getAttribute('data-theme')).toBe('invented-theme');
      expect(stage.getAttribute('data-qt-density')).toBe('compact');
      expect(stage.hasAttribute('data-inspect-target')).toBe(true);
    }
    fixture.componentInstance.stage.set({ themeId: 'invented-theme', choiceAttributes: {} });
    await settle(fixture);
    expect(stages[0].hasAttribute('data-qt-density')).toBe(false);
  });

  it('lets no link inside it go anywhere', async () => {
    const { fixture, element } = await gallery();
    fixture.componentInstance.query.set('qt-wikilink');
    await settle(fixture);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    article(element, 'qt-wikilink').querySelector('a')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });

  it('inspects its own specimen, and outlines the hook on the page outside the gallery', async () => {
    const { fixture, element } = await gallery();
    const tooltip = article(element, 'qt-tooltip');
    button('Inspect this', tooltip).click();
    await settle(fixture);
    await expect.poll(() => document.querySelector('qt-inspect-panel')?.textContent ?? '').toContain('.qt-tooltip');
    expect(tooltip.querySelector('[role="status"]')!.textContent).toBe('');

    button('Show on this page', tooltip).click();
    await settle(fixture);
    expect(tooltip.querySelector('[role="status"]')!.textContent).toBe('1 element on the page wears it, outlined.');

    element.querySelector('p.qt-tooltip:not([data-specimen-stage] *)')!.remove();
    button('Show on this page', tooltip).click();
    await settle(fixture);
    expect(tooltip.querySelector('[role="status"]')!.textContent).toBe('Nothing on the page outside the gallery wears it just now.');
    TestBed.inject(InspectService).select(null);
  });

  it('says so when a hook has no specimen', async () => {
    const { fixture, element } = mount(UndrawnHost, [fakeTheme().provider]);
    await settle(fixture);
    expect(element.querySelector('[role="note"]')!.textContent).toBe('No specimen has been drawn for this hook yet.');
    button('Inspect this', element).click();
    await settle(fixture);
    expect(element.querySelector('[role="status"]')!.textContent).toBe('Nothing to inspect here.');
  });
});
