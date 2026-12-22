import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { ToastRegion } from './ui/toast-region';

/**
 * The root of the Angular app (5.0 port): the router's outlet and the one
 * toast region. What shows is the route's: the workspace shell at
 * `/workspace` (phase A6), start-up's pages (phase A5), the primitives
 * gallery at `/gallery` until cutover. See `app.routes.ts`.
 */
@Component({
  selector: 'qt-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, ToastRegion],
  template: `
    <router-outlet />
    <qt-toast-region />
  `,
})
export class App {}
