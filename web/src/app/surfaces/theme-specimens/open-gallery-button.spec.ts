import { inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { clearBody, mount, settle } from '../../testing/dom';
import { fakeSession } from '../../testing/workspace';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { OpenGalleryButton } from './open-gallery-button';
import { button } from './testing';

afterEach(() => {
  clearBody();
  localStorage.clear();
});

describe('the “Open the gallery” button', () => {
  it('opens the gallery in the pane beside the focused one', async () => {
    const { fixture, element } = mount(OpenGalleryButton, [fakeSession().provider]);
    await settle(fixture);
    const workspace = TestBed.inject(WorkspaceService);
    button('Open the gallery', element).click();
    const right = workspace.state().panes.right!;
    expect(right.order.map((id) => workspace.state().tabs[id].kind)).toEqual(['theme-specimens']);
  });

  it('opens it beside the tab the button is in, whichever pane has the focus', async () => {
    // The editor's own tab, on the left.
    const editorTab = { provide: WorkspaceTabRef, useFactory: () => ({ id: inject(WorkspaceService).openTab('theme-editor') }) };
    const { fixture, element } = mount(OpenGalleryButton, [fakeSession().provider, editorTab]);
    await settle(fixture);
    const workspace = TestBed.inject(WorkspaceService);
    workspace.openTab('about', undefined, { pane: 'right' });
    expect(workspace.state().focusedPane).toBe('right');
    button('Open the gallery', element).click();
    const kinds = (order: readonly string[]) => order.map((id) => workspace.state().tabs[id].kind);
    expect(kinds(workspace.state().panes.right!.order)).toEqual(['about', 'theme-specimens']);
    expect(kinds(workspace.state().panes.left.order)).not.toContain('theme-specimens');
  });
});
