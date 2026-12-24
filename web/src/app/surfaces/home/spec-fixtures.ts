/** Made-up home-page data and stand-ins for this folder's specs. Imported by `*.spec.ts` files only. */

import { provideZonelessChangeDetection, signal, type EnvironmentProviders, type Provider, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { QueryClient } from '@tanstack/angular-query';
import { vi } from 'vitest';

import type { HomepageCharacter, HomepageProject, RecentChat } from '@/lib/services/home-data.types';

import { DataFeedback } from '../../data/feedback';
import { QuickHideState, type QuickHideChat, type QuickHideTag } from '../../data/quick-hide';
import { shellDoors } from '../../testing/doors';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { windowContainer } from '../../ui/dialog-layer';

export function recentChat(over: Partial<RecentChat> = {}): RecentChat {
  return {
    id: 'chat-1',
    title: 'Test Chat',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastMessageAt: null,
    participants: [seat('Alice')],
    _count: { messages: 42 },
    conciergeState: 'moderated',
    dangerCategories: [],
    ...over,
  };
}

/** A character's seat in a chat. */
export function seat(name: string, over: Partial<RecentChat['participants'][number]> & { tags?: string[] } = {}): RecentChat['participants'][number] {
  const { tags, ...rest } = over;
  return {
    id: `seat-${name}`,
    type: 'CHARACTER',
    isActive: true,
    displayOrder: 0,
    character: { id: `character-${name}`, name, defaultImage: null, tags },
    ...rest,
  };
}

export function project(over: Partial<HomepageProject> = {}): HomepageProject {
  return {
    id: 'proj-1',
    name: 'Test Project',
    description: 'A test project',
    color: '#ff0000',
    icon: null,
    chatCount: 5,
    lastActivity: new Date().toISOString(),
    ...over,
  };
}

export function character(over: Partial<HomepageCharacter> = {}): HomepageCharacter {
  return {
    id: 'char-1',
    name: 'Alice',
    title: 'Test Title',
    defaultImageId: null,
    defaultImage: null,
    tags: [],
    isFavorite: false,
    npc: false,
    chatCount: 0,
    groups: [],
    progressions: {},
    ...over,
  };
}

/** A quick-hide state a spec steers. */
export class FakeQuickHide extends QuickHideState {
  readonly quickHideTags = signal<readonly QuickHideTag[]>([]);
  readonly hiddenTagIds = signal<ReadonlySet<string>>(new Set());
  readonly hideDangerousChats = signal(false);
  readonly includeAutonomousRooms = signal(false);
  readonly hideSalonImages = signal(false);
  readonly loading = signal(false);
  /** Every chat the rule was asked about. */
  readonly asked: QuickHideChat[] = [];

  toggleTag(tagId: string): void {
    this.hiddenTagIds.update((ids) => (ids.has(tagId) ? new Set([...ids].filter((id) => id !== tagId)) : new Set([...ids, tagId])));
  }
  toggleHideDangerousChats(): void {
    this.hideDangerousChats.update((on) => !on);
  }
  toggleIncludeAutonomousRooms(): void {
    this.includeAutonomousRooms.update((on) => !on);
  }
  toggleHideSalonImages(): void {
    this.hideSalonImages.update((on) => !on);
  }
  shouldHideByIds(tagIds: readonly (string | null | undefined)[] = []): boolean {
    return tagIds.some((id) => !!id && this.hiddenTagIds().has(id));
  }
  shouldHideChat(chat: QuickHideChat): boolean {
    this.asked.push(chat);
    return this.shouldHideByIds(chat.characterTags) || (this.hideDangerousChats() && chat.conciergeState === 'unmoderated');
  }
}

/** Mount a component of the home page in the document, with a query cache, a session and a router behind it. */
export function mountHome<T>(
  component: Type<T>,
  inputs: Record<string, unknown> = {},
  options: { providers?: (Provider | EnvironmentProviders)[]; routes?: Record<string, RouteAnswer>; client?: QueryClient } = {},
) {
  const { fetchImpl, requests } = routedFetch({
    'GET /api/v1/settings/chat': { id: 'settings-1' },
    'GET /api/v1/connection-profiles': { profiles: [] },
    ...options.routes,
  });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(options.client ?? createTestQueryClient(), [
    provideZonelessChangeDetection(),
    provideRouter([]),
    fakeSession().provider,
    ...shellDoors(),
    { provide: DataFeedback, useValue: { success: vi.fn(), error: vi.fn() } },
    ...(options.providers ?? []),
  ]);
  const fixture: ComponentFixture<T> = TestBed.createComponent(component);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  const element = fixture.nativeElement as HTMLElement;
  windowContainer()?.appendChild(element);
  fixture.detectChanges();
  return { fixture, element, requests };
}

/** An element's words, with runs of white space as one space. */
export function words(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Say how focus arrived: jsdom answers `:focus-visible` with false for a dispatched focus event. */
export function stubFocusVisible(visible: boolean) {
  const realMatches = Element.prototype.matches;
  return vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
    return selector === ':focus-visible' ? visible : realMatches.call(this, selector);
  });
}
