import { inject } from '@angular/core';
import { Router, type Route, type Routes, type UrlTree } from '@angular/router';

import { HOME_ADDRESS, oldRouteWorkspaceAddress } from './workspace/old-routes';
import { OLD_ROUTE_PATHS } from './workspace/old-route-paths';
import { startupRoutes } from './workspace/startup-routes';

/** A kept old address, redirected to the workspace tab it names. */
const toWorkspace: NonNullable<Route['redirectTo']> = ({ url, queryParams }): UrlTree => {
  const path = `/${url.map((segment) => segment.path).join('/')}`;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(queryParams)) {
    if (typeof value === 'string') query.set(key, value);
  }
  const search = query.toString();
  return inject(Router).parseUrl(oldRouteWorkspaceAddress(search ? `${path}?${search}` : path));
};

const toHome: NonNullable<Route['redirectTo']> = (): UrlTree => inject(Router).parseUrl(HOME_ADDRESS);

/**
 * The app's routes (5.0 port, spec 2 §5.5). There are few real ones:
 *
 * - `/workspace`: the shell, every surface a tab inside it (phase A6).
 * - `/gallery`: the primitives gallery, a development page that nothing links to.
 *   The component specs and the axe audits run on it.
 * - Start-up's pages (`/setup`, `/setup/profile`, `/setup/quick`,
 *   `/setup/providers`, `/unlock`; phase A5), which the start-up gate draws
 *   in the app's place and which are always loaded as pages
 *   (`workspace/startup-routes.ts`).
 *
 * Every other address the app or the desktop shell still produces (decision
 * D17) redirects into `/workspace?open=…`; `/` and anything unknown, the
 * dropped legacy aliases included, go Home.
 */
export const routes: Routes = [
  {
    path: 'workspace',
    loadComponent: () => import('./workspace/workspace-shell').then((m) => m.WorkspaceShell),
  },
  {
    path: 'gallery',
    loadComponent: () => import('./ui/gallery/primitives-gallery').then((m) => m.PrimitivesGallery),
  },
  ...startupRoutes,
  ...OLD_ROUTE_PATHS.map((path): Route => ({ path, redirectTo: toWorkspace })),
  { path: '**', redirectTo: toHome },
];
