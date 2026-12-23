import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { provideRouter, withRouterConfig } from '@angular/router';

import { routes } from './app.routes';
import { DataFeedback } from './data/feedback';
import { provideQueryClient } from './data/query-client';
import { provideRealtime } from './data/realtime.service';
import { NewChatDialogs } from './surfaces/new-chat/new-chat-dialogs';
import { SUBSYSTEM_BACKDROP_REPORTER } from './theme/subsystem-info';
import { ToastService } from './ui/toast.service';
import { NewChatDoor } from './workspace/doors';
import { provideThemeSettingsOpener } from './workspace/startup-routes';
import { reportWorkspaceBackdrop } from './workspace/workspace-backdrop';

/** Zoneless, standalone, signals: `zone.js` is not installed. */
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    // The routes (spec 2 §5.5). The workspace writes its own address as tabs
    // change, so the router may be asked for the address it thinks it is
    // already on: it must run that navigation, not skip it.
    provideRouter(routes, withRouterConfig({ onSameUrlNavigation: 'reload' })),
    // The one query cache, with the defaults both UIs share (spec 2 §5.4).
    provideQueryClient(),
    // The realtime socket, tied to that cache.
    provideRealtime(),
    // The data layer's writers report a failed or landed save as a toast (spec 2 §5.6).
    { provide: DataFeedback, useExisting: ToastService },
    // The theme's "Open settings" action opens the Settings tab in place (start-up's door).
    provideThemeSettingsOpener(),
    // A view's subsystem picture is painted by the workspace's one backdrop. The
    // view calls this where it may inject, so it reports for its own tab.
    {
      provide: SUBSYSTEM_BACKDROP_REPORTER,
      useValue: (url: () => string | null) => reportWorkspaceBackdrop(url, () => false),
    },
    // The New Chat dialog, wherever the shell or a link asks for it (lane L2).
    { provide: NewChatDoor, useExisting: NewChatDialogs },
  ],
};
