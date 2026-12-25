import { signal } from '@angular/core';

import { clearBody, mount } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { ScenariosView } from './scenarios-view';
import { pageText, scenario, stubServer, until } from './testing';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ScenariosView', () => {
  it('shows the general shelf, and reads it again when the tab is come back to', async () => {
    const listed: ReturnType<typeof scenario>[] = [];
    const { requests } = stubServer({ 'GET /api/v1/scenarios': () => ({ scenarios: listed, warnings: [] }) });
    const visible = signal(true);
    configureQueryTestBed(createTestQueryClient(), [{ provide: WorkspaceTabRef, useValue: { id: 't1', visible } }]);
    const { fixture } = mount(ScenariosView);
    await until(fixture, () =>
      expect(pageText()).toContain("No general scenarios yet. Compose one and it'll appear in every New Chat dialog from now on."),
    );
    expect(document.querySelector('h1.qt-heading-1')!.textContent!.trim()).toBe('Scenarios');
    expect(pageText()).toContain(
      "Starting scenes you'd like Quilltap to remember for every conversation, no matter the project or company kept. They live in the “Quilltap General” document store and are offered",
    );
    expect(requests).toHaveLength(1);

    listed.push(scenario());
    visible.set(false);
    await until(fixture, () => expect(requests).toHaveLength(1));
    visible.set(true);
    await until(fixture, () => expect(pageText()).toContain('The Tavern'));
    expect(document.querySelector<HTMLInputElement>('input[type="radio"]')!.title).toBe('Set as general default');
  });
});
