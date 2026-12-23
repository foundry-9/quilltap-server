import { signal } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';

import { version } from '../../../../../package.json';
import { clearBody, mount, settle } from '../../testing/dom';
import { ThemeService } from '../../theme/theme.service';
import { WorkspaceBackdropRegistry } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { AboutView, copyrightYears } from './about-view';

afterEach(clearBody);

function open() {
  const isLoading = signal(true);
  const mounted = mount(AboutView, [
    { provide: ThemeService, useValue: { isLoading } },
    { provide: WorkspaceTabRef, useValue: { id: 'about-tab' } },
  ]);
  return { ...mounted, isLoading, page: mounted.element.querySelector('.qt-about-intro')! };
}

describe('the About tab', () => {
  it('holds its introduction until the theme has finished applying', async () => {
    const { fixture, isLoading, page } = open();
    expect(page.hasAttribute('data-theme-ready')).toBe(false);
    isLoading.set(false);
    await settle(fixture);
    expect(page.getAttribute('data-theme-ready')).toBe('true');
  });

  it('gives its picture to the page and to the workspace’s one backdrop', async () => {
    const { fixture, page } = open();
    await settle(fixture);
    expect(page.getAttribute('style')).toContain('--story-background-url');
    expect(page.getAttribute('style')).toContain('right center');
    const registry = fixture.debugElement.injector.get(WorkspaceBackdropRegistry);
    expect(registry.entries()['about-tab']).toEqual({ url: '/images/about.webp', isSalon: false });
  });

  it('names the running version in its badge', () => {
    const { page } = open();
    const badge = page.querySelector<HTMLImageElement>(`img[alt="Version ${version}"]`)!;
    expect(badge.src).toContain(`/badge/version-${version.replace(/-/g, '--')}-yellow.svg`);
  });

  it('opens every outside link in a tab of its own, and goes home in place', () => {
    const { page } = open();
    const links = [...page.querySelectorAll('a')];
    const outside = links.filter((link) => link.getAttribute('href')!.startsWith('https:'));
    expect(outside.length).toBeGreaterThan(10);
    expect(outside.every((link) => link.target === '_blank' && link.rel === 'noopener noreferrer')).toBe(true);
    expect(links.at(-1)!.getAttribute('href')).toBe('/');
    expect(links.at(-1)!.textContent!.trim()).toBe('← Back to Home');
  });

  it('counts the copyright from 2025', () => {
    expect(copyrightYears(2025)).toBe('2025');
    expect(copyrightYears(2027)).toBe('2025-2027');
  });
});
