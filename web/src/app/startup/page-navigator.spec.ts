import { TestBed } from '@angular/core/testing';

import { PageNavigator, isSetupPath, isUnlockPath } from './page-navigator';

describe('PageNavigator', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('reads the address the page was loaded with', () => {
    const navigator = TestBed.inject(PageNavigator);

    expect(navigator.path).toBe(location.pathname);
    expect(navigator.pathAndSearch).toBe(location.pathname + location.search);
  });

  it('counts /setup and everything below it as a set-up page', () => {
    expect(isSetupPath('/setup')).toBe(true);
    expect(isSetupPath('/setup/profile')).toBe(true);
    expect(isSetupPath('/setup/providers')).toBe(true);
    expect(isSetupPath('/')).toBe(false);
    expect(isSetupPath('/unlock')).toBe(false);
    expect(isSetupPath('/settings')).toBe(false);
  });

  it('counts only /unlock as the unlock page', () => {
    expect(isUnlockPath('/unlock')).toBe(true);
    expect(isUnlockPath('/unlock/again')).toBe(false);
    expect(isUnlockPath('/')).toBe(false);
    expect(isUnlockPath('/setup')).toBe(false);
  });
});
