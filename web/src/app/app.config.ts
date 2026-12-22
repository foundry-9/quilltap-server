import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';

import { DataFeedback } from './data/feedback';
import { provideQueryClient } from './data/query-client';
import { provideRealtime } from './data/realtime.service';
import { ToastService } from './ui/toast.service';

/** Zoneless, standalone, signals: `zone.js` is not installed. */
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    // The one query cache, with the defaults both UIs share (spec 2 §5.4).
    provideQueryClient(),
    // The realtime socket, tied to that cache.
    provideRealtime(),
    // The data layer's writers report a failed or landed save as a toast (spec 2 §5.6).
    { provide: DataFeedback, useExisting: ToastService },
  ],
};
