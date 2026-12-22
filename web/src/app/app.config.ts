import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core';

import { provideQueryClient } from './data/query-client';
import { provideRealtime } from './data/realtime.service';

/** Zoneless, standalone, signals: `zone.js` is not installed. */
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    // The one query cache, with the defaults both UIs share (spec 2 §5.4).
    provideQueryClient(),
    // The realtime socket, tied to that cache.
    provideRealtime(),
  ],
};
