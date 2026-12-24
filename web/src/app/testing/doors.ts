/**
 * Quiet stand-ins for the doors `app.config.ts` fills, for a spec that draws
 * something behind which a door stands. Each does nothing and records what it
 * was asked; a spec about one door provides its own after these.
 */

import { ChangeDetectionStrategy, Component, signal, type Provider } from '@angular/core';
import { vi } from 'vitest';

import { ImageGenerationDoor } from '../surfaces/library/doors';
import { ChatDocumentOpener, ChatImageViewer } from '../surfaces/qtap-links/doors';
import {
  BrahmaConsoleDoor,
  DocumentPickerDoor,
  HelpChatDoor,
  NavPanelViews,
  NewChatDoor,
  QuickHideDoor,
} from '../workspace/doors';
import { DocumentInChatDoor } from '../workspace/search/open-document-from-search';

@Component({ selector: 'qt-test-nav-panel', changeDetection: ChangeDetectionStrategy.OnPush, template: `<p>A panel</p>` })
class NavPanel {}

/** The doors the workspace's shell opens (`workspace/doors.ts`), and the search's. */
export function shellDoors(): Provider[] {
  const panel = () => Promise.resolve(NavPanel);
  return [
    { provide: NewChatDoor, useValue: { open: vi.fn() } },
    {
      provide: HelpChatDoor,
      useValue: {
        isEligible: signal(true),
        eligibilityLoading: signal(false),
        openHelpChat: vi.fn(),
        reportWorkspacePageUrl: vi.fn(),
      },
    },
    { provide: BrahmaConsoleDoor, useValue: { isEligible: signal(true) } },
    { provide: DocumentPickerDoor, useValue: { open: vi.fn() } },
    { provide: QuickHideDoor, useValue: { hasAnyHidden: signal(false) } },
    { provide: NavPanelViews, useValue: { views: { themes: panel, 'quick-hide': panel } } },
    { provide: DocumentInChatDoor, useValue: { open: vi.fn(() => Promise.resolve()) } },
  ];
}

/** What a followed `qtap://` link opens in a chat. */
export function qtapDoors(): Provider[] {
  return [
    { provide: ChatDocumentOpener, useValue: { open: vi.fn(() => Promise.resolve()) } },
    { provide: ChatImageViewer, useValue: { open: vi.fn() } },
  ];
}

/** The Generate with AI dialog, closed without a picture. */
export function imageGenerationDoor(): Provider {
  return { provide: ImageGenerationDoor, useValue: { open: vi.fn(() => Promise.resolve(null)) } };
}
