import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';
import { provideRouter, withRouterConfig } from '@angular/router';

import { routes } from './app.routes';
import { DataFeedback } from './data/feedback';
import { provideQueryClient } from './data/query-client';
import { provideRealtime } from './data/realtime.service';
import { ImageGenerationDialogs } from './surfaces/generate-image/image-generation-dialogs';
import { ImageGenerationDoor } from './surfaces/library/doors';
import { ToastService } from './ui/toast.service';
import { provideThemeSettingsOpener } from './workspace/startup-routes';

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
    // The image upload dialog's "Generate with AI" opens the quick Generate Image dialog.
    { provide: ImageGenerationDoor, useExisting: ImageGenerationDialogs },
  ],
};
