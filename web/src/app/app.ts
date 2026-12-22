import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { StartupGate } from './startup/startup-gate';
import { ToastRegion } from './ui/toast-region';

/**
 * The root of the Angular app (5.0 port): the start-up gate, the router's
 * outlet inside it, and the one toast region.
 *
 * The gate (`qt-startup-gate`, phase A5) is the outermost thing. It draws
 * set-up, unlock, a stopped notice or the start-up screen in the app's place
 * until the instance is open, and the outlet it is handed is not created
 * before then: so no route's page, the workspace shell (`/workspace`, phase
 * A6) included, exists or asks the server anything while the gate is shut.
 * What shows once it opens is the route's. See `app.routes.ts`.
 */
@Component({
  selector: 'qt-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, StartupGate, ToastRegion],
  template: `
    <qt-startup-gate>
      <ng-template>
        <router-outlet />
      </ng-template>
    </qt-startup-gate>
    <qt-toast-region />
  `,
})
export class App {}
