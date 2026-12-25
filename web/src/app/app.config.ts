import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { provideRouter, withRouterConfig } from '@angular/router';

import { routes } from './app.routes';
import { DataFeedback } from './data/feedback';
import { QuickHideState } from './data/quick-hide';
import { provideQueryClient } from './data/query-client';
import { provideRealtime } from './data/realtime.service';
import { provideResizeObserverNoticeFilter } from './resize-observer-notice';
import { FloatingConsole } from './surfaces/brahma/floating-console';
import { provideNavPanels } from './surfaces/home/nav-panels';
import { provideDiagrams } from './surfaces/document/diagrams/provide-diagrams';
import { DocumentPickers } from './surfaces/document/document-pickers';
import { DocumentInChat } from './surfaces/document/open-document-in-chat';
import { NewChatDialogs } from './surfaces/new-chat/new-chat-dialogs';
import { HelpChat } from './surfaces/help/help-chat';
import { ImageGenerationDialogs } from './surfaces/generate-image/image-generation-dialogs';
import { ImageGenerationDoor } from './surfaces/library/doors';
import { ChatDocumentOpener } from './surfaces/qtap-links/doors';
import { provideQtapDocumentLinks } from './surfaces/qtap-links/dress-qtap-links';
import { ChatImageViewer } from './surfaces/qtap-links/doors';
import { LinkedPictures } from './surfaces/salon/linked-pictures';
import { ChatVisibility } from './surfaces/salon-list/chat-visibility';
import { HelpTopics } from './ui/help-topic-button';
import { QuickHide } from './ui/quick-hide';
import { ToastService } from './ui/toast.service';
import { BrahmaConsoleDoor, DocumentPickerDoor, HelpChatDoor, NewChatDoor, QuickHideDoor } from './workspace/doors';
import { DocumentInChatDoor } from './workspace/search/open-document-from-search';
import { provideThemeSettingsOpener } from './workspace/startup-routes';
import { provideSubsystemBackdropReporter } from './workspace/workspace-backdrop';

/** Zoneless, standalone, signals: `zone.js` is not installed. */
export const appConfig: ApplicationConfig = {
  providers: [
    // Drops the browser's harmless ResizeObserver notice. Before the listeners
    // below, which report every uncaught error they are left.
    provideResizeObserverNoticeFilter(),
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    // The routes (spec 2 §5.5). The workspace writes its own address as tabs
    // change, so the router may be asked for the address it thinks it is
    // already on: it must run that navigation, not skip it.
    provideRouter(routes, withRouterConfig({ onSameUrlNavigation: 'reload' })),
    // The one query cache, with the defaults of `makeQueryClient` (spec 2
    // §5.4).
    provideQueryClient(),
    // The realtime socket, tied to that cache.
    provideRealtime(),
    // The data layer's writers report a failed or landed save as a toast (spec 2 §5.6).
    { provide: DataFeedback, useExisting: ToastService },
    // The theme's "Open settings" action opens the Settings tab in place (start-up's door).
    provideThemeSettingsOpener(),
    // What the rail's Theme and Quick-hide panels show (the shell's door).
    provideNavPanels(),
    // A view's subsystem picture is painted by the workspace's one backdrop.
    provideSubsystemBackdropReporter(),
    // The New Chat dialog, wherever the shell or a link asks for it (lane L2).
    { provide: NewChatDoor, useExisting: NewChatDialogs },
    // Help: the rail's item, and every help button's page (lane L31).
    { provide: HelpChatDoor, useExisting: HelpChat },
    { provide: HelpTopics, useExisting: HelpChat },
    // The Brahma Console: whether the rail may open it, and its button and floating dialog (lane L26).
    { provide: BrahmaConsoleDoor, useExisting: FloatingConsole },
    // The image upload dialog's "Generate with AI" opens the quick Generate Image dialog.
    { provide: ImageGenerationDoor, useExisting: ImageGenerationDialogs },
    // Diagram files, and the diagram fences and links of a document, are drawn (lane L8).
    provideDiagrams(),
    // The rail's Open Document, and a document result opened in the chat on screen.
    { provide: DocumentPickerDoor, useExisting: DocumentPickers },
    { provide: DocumentInChatDoor, useExisting: DocumentInChat },
    // ...and a document link followed in a chat.
    { provide: ChatDocumentOpener, useExisting: DocumentInChat },
    // A `qtap://` link in a Library document opens what it names (lane L24).
    provideQtapDocumentLinks(),
    // A picture such a link names in a chat, over the whole window (lane L3).
    { provide: ChatImageViewer, useExisting: LinkedPictures },
    // One quick-hide, for every list and picture that honours it, the chat list and the rail's eye (lane L7).
    { provide: QuickHideState, useExisting: QuickHide },
    { provide: ChatVisibility, useExisting: QuickHide },
    { provide: QuickHideDoor, useExisting: QuickHide },
  ],
};
