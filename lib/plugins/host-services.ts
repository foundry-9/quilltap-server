/**
 * Host Services for Plugins
 *
 * The one place the host hands its services to plugins: a logger that writes
 * into Quilltap's own log, and the application's version. The contract —
 * which services exist and how they reach a plugin's own bundled copy of the
 * SDK — is defined once, in `@quilltap/plugin-types` (`QuilltapHostServices`,
 * `provideHostServices`). This module is the host's implementation of it, and
 * the only host code that may call those functions.
 *
 * Adding a service: add it to `QuilltapHostServices` in plugin-types, provide
 * it here, and read it in `@quilltap/plugin-utils`. Never write a host global
 * by hand.
 *
 * @module plugins/host-services
 */

import {
  provideHostServices,
  withdrawHostServices,
  type QuilltapHostServices,
} from '@quilltap/plugin-types';
import packageJson from '@/package.json';
import { logger } from '@/lib/logger';
import { pluginLoggerFactory } from './plugin-logger-bridge';

/**
 * Provide the host's services to plugins.
 *
 * Call before any plugin is loaded: a plugin creates its logger at module
 * load, and one created before the services are in place falls back to the
 * console for the life of the process.
 */
export function provideHostServicesToPlugins(): void {
  const services: QuilltapHostServices = {
    createLogger: pluginLoggerFactory,
    appVersion: packageJson.version,
  };

  provideHostServices(services);

  logger.debug('Host services provided to plugins', {
    context: 'plugins.host-services',
    services: Object.keys(services),
    appVersion: services.appVersion,
  });
}

/**
 * Withdraw the host's services.
 *
 * Called when the plugin system is reset, and by tests.
 */
export function withdrawHostServicesFromPlugins(): void {
  withdrawHostServices();

  logger.debug('Host services withdrawn from plugins', {
    context: 'plugins.host-services',
  });
}
