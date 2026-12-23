/**
 * The specimen gallery covers the hook catalogue: the Angular counterpart of
 * `__tests__/unit/components/theme-specimens/coverage.test.tsx`, run on the
 * Angular specimens against the same catalogue.
 *
 * The gallery is rendered whole and every catalogued hook must be drawn in its
 * own specimen: its class, every closed variant value (an open set by a
 * sample), every class state and every value of every ARIA state. A hook added
 * to the catalogue without a specimen fails here, and so does a specimen left
 * behind for a hook the catalogue no longer has.
 */

import { ChangeDetectionStrategy, Component, viewChild } from '@angular/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HOOKS } from '@/lib/themes/hooks';
import { specimenInstances } from '@/lib/ui/theme/specimen-instances';

import { clearBody, mount, settle } from '../../testing/dom';
import { SpecimenGallery, type GalleryMode } from './specimen-gallery';
import { fakeTheme } from './testing';

/**
 * Hooks that cannot sensibly be shown, each with its reason. Expected to stay
 * (nearly) empty: adding one here needs a reason a reviewer will accept.
 */
const NOT_SHOWN: Readonly<Record<string, string>> = {};

@Component({
  selector: 'qt-coverage-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SpecimenGallery],
  template: `<qt-specimen-gallery query="" [modes]="modes" [stage]="stage" idPrefix="t" />`,
})
class Host {
  readonly modes: GalleryMode[] = ['light'];
  readonly stage = { themeId: 'default', choiceAttributes: {} };
  readonly gallery = viewChild.required(SpecimenGallery);
}

describe('the specimen gallery covers the hook catalogue', () => {
  // Rendered once and copied: the test bed is reset between tests.
  let container: HTMLElement;
  let drawn: string[];

  beforeAll(async () => {
    const { fixture, element } = mount(Host, [fakeTheme().provider]);
    await settle(fixture);
    container = element.cloneNode(true) as HTMLElement;
    drawn = [...fixture.componentInstance.gallery().specimens().keys()];
  });
  afterAll(clearBody);

  it('has a specimen for every hook, and none for a hook that is gone', () => {
    const catalogued = new Set<string>(HOOKS.map((h) => h.className));
    const missing = HOOKS.filter((h) => !drawn.includes(h.className) && !NOT_SHOWN[h.className]).map((h) => h.className);
    const stale = drawn.filter((c) => !catalogued.has(c));
    expect({ missing, stale }).toEqual({ missing: [], stale: [] });
  });

  it.each(HOOKS.filter((h) => !NOT_SHOWN[h.className]).map((h) => [h.className, h] as const))(
    '%s is drawn in every variant and state',
    (className, hook) => {
      const article = container.querySelector(`[data-specimen-for="${className}"]`);
      expect(article).not.toBeNull();
      // Each instance in its own item and on its own stage: the theme probe
      // (scripts/theme-probe) addresses it as
      // [data-specimen-for] [data-specimen-instance] [data-specimen-stage].
      const absent = specimenInstances(hook)
        .filter((i) => !article!.querySelector(`[data-specimen-instance="${i.key.replace(/"/g, '\\"')}"] [data-specimen-stage] ${i.selector}`))
        .map((i) => i.key);
      expect(absent).toEqual([]);
    },
  );

  it('draws every instance on a stage wearing the shown theme', () => {
    const stages = container.querySelectorAll('[data-specimen-stage]');
    const expected = HOOKS.reduce((n, h) => n + specimenInstances(h).length, 0);
    expect(stages.length).toBe(expected);
    for (const stage of Array.from(stages)) {
      expect(stage.getAttribute('data-theme')).toBe('default');
      expect(stage.classList.contains('light')).toBe(true);
    }
  });

  it('carries no DOM id inside a stage', () => {
    expect(container.querySelectorAll('[data-specimen-stage] [id]')).toHaveLength(0);
  });
});
