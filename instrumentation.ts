/**
 * Next.js Instrumentation
 *
 * Next runs `register()` once on server start-up; the unlock route runs it
 * again after the passphrase is given. It runs the start-up phase table
 * (`lib/startup/phases/server.ts`) through `runServerStartup`
 * (`lib/startup/run-phases.ts`): migrations first, before any request is
 * served (a failed run exits the process), then plugins, file storage, the
 * boot-time repairs and backfills, and the schedulers. The phases, the runner
 * and how to add one: docs/developer/rules/platform.md, "Start-up phases".
 *
 * Node only. Next also compiles this file for the Edge runtime, and only code
 * behind the `NEXT_RUNTIME === 'nodejs'` test is dropped from that build: a
 * value import outside it drags better-sqlite3 into the Edge bundle, which
 * fails to build and turns every page into a 500
 * (`instrumentation-edge-safety.test.ts`).
 *
 * @see https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
 */

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { runServerStartup } = await import('./lib/startup/run-phases');
    await runServerStartup();
  }
}
