import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import type { WorkspaceTab } from '@/lib/workspace/types';

import { clearBody, settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { WorkspaceBackdropRegistry } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { HomeTab } from './home-tab';
import { character, mountHome, project, recentChat, words } from './spec-fixtures';

const HOME = {
  displayName: 'Ottoline',
  recentChats: [recentChat({ title: 'Supper' })],
  projects: [project()],
  characters: [character()],
  characterTotal: 1,
};

const tab: WorkspaceTab = { id: 'home', kind: 'home', title: 'Home', icon: 'sparkles' };
const IN_TAB = { provide: WorkspaceTabRef, useValue: { id: 'home', tab: signal(tab), visible: signal(true) } };

/** A picture that loads the moment it is asked for. */
class InstantImage {
  onload: (() => void) | null = null;
  set src(_: string) {
    queueMicrotask(() => this.onload?.());
  }
}

describe('HomeTab', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('says it is setting the table, then draws the header and the bands', async () => {
    const { element, fixture, requests } = mountHome(HomeTab, {}, { routes: { 'GET /api/v1/system/home': HOME } });
    expect(words(element)).toBe('Setting the table…');
    await settle(fixture);
    await settle(fixture);
    expect(requests.map((request) => request.url)).toContain('/api/v1/system/home');
    expect(words(element.querySelector('.qt-homepage-container > .qt-homepage-header h1'))).toBe('Welcome back, Ottoline!');
    expect([...element.querySelectorAll('.qt-homepage-grid .qt-homepage-section')].map((band) => band.getAttribute('data-section'))).toEqual([
      'resume',
      'characters',
      'projects',
    ]);
    // No collage: the root is unmarked, so a theme's page background shows.
    const root = element.querySelector<HTMLElement>('.qt-homepage-container')!;
    expect(root.classList.contains('qt-homepage-backdrop')).toBe(false);
    expect(root.style.getPropertyValue('--story-background-url')).toBe('');
  });

  it('greets a newcomer, who has no chats', async () => {
    const { element, fixture } = mountHome(HomeTab, {}, { routes: { 'GET /api/v1/system/home': { ...HOME, recentChats: [] } } });
    await settle(fixture);
    await settle(fixture);
    expect(words(element.querySelector('h1'))).toBe('Welcome to Quilltap, Ottoline!');
  });

  it('says when the payload could not be had', async () => {
    const refused = jsonResponse({ error: 'no' }, 500);
    const { element, fixture } = mountHome(HomeTab, {}, { routes: { 'GET /api/v1/system/home': refused } });
    await settle(fixture);
    await settle(fixture);
    expect(words(element.querySelector('p.qt-text-destructive'))).toBe('The home parlour could not be readied just now.');
  });

  it('hands a collage to the workspace backdrop and marks its root so a theme background stands aside', async () => {
    vi.stubGlobal('Image', InstantImage);
    const shape = window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait';
    const { element, fixture } = mountHome(HomeTab, {}, {
      providers: [IN_TAB],
      routes: {
        'GET /api/v1/system/home': HOME,
        'GET /api/v1/settings/chat': { id: 'settings-1', dynamicBackgrounds: { enabled: true } },
        [`GET /api/v1/system/dynamic-backgrounds?scope=home&orientation=${shape}`]: {
          enabled: true, available: true, count: 4, refreshMinutes: 3, url: '/collage/home.webp',
        },
      },
    });
    const root = () => element.querySelector<HTMLElement>('.qt-homepage-container');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(root()?.classList.contains('qt-homepage-backdrop')).toBe(true);
    });
    expect(root()!.style.getPropertyValue('--story-background-url')).toBe("url('/collage/home.webp')");
    expect(TestBed.inject(WorkspaceBackdropRegistry).entries()).toEqual({ home: { url: '/collage/home.webp', isSalon: false } });
  });
});
