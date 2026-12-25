import { TestBed } from '@angular/core/testing';

import { QuickHideState } from '../data/quick-hide';
import { HIDES_BY_TAGS } from './quick-hide-rule';

describe('HIDES_BY_TAGS', () => {
  it('hides nothing while no quick-hide state is provided', () => {
    expect(TestBed.inject(HIDES_BY_TAGS)(['secret'])).toBe(false);
  });

  it("is the quick-hide state's own rule once there is one", () => {
    const state = { shouldHideByIds: (ids: readonly string[] = []) => ids.includes('secret') };
    TestBed.configureTestingModule({ providers: [{ provide: QuickHideState, useValue: state }] });
    const hides = TestBed.inject(HIDES_BY_TAGS);
    expect([hides(['secret']), hides(['plain']), hides()]).toEqual([true, false, false]);
  });
});
