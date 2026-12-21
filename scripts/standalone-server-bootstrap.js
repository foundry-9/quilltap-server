// The standalone tree's `server.js`: what the tarball, the Docker images and
// the Electron shell run (`node server.js`, with the tree's root as the working
// directory). A small CommonJS bootstrap, so the entry's name and format stay
// what the shell expects (docs/developer/features/v5-0-server.md §5.8):
//
//   1. force NODE_ENV=production, so the server and Next stay out of dev mode;
//   2. repair node-pty's spawn-helper (below);
//   3. import the server, the ES-module bundle `vite build --app` wrote to
//      dist/server/main.mjs.
//
// It no longer hands Next its build's configuration
// (__NEXT_PRIVATE_STANDALONE_CONFIG): the server does that itself before it
// creates Next (server/http/next-standalone.ts).
//
// scripts/stage-server-bundle.mjs copies this file into the tree.
'use strict';
process.env.NODE_ENV = 'production';
const fs = require('fs');
const path = require('path');

// node-pty (Ariel terminals) needs a `spawn-helper` executable sitting beside
// the pty.node it loads, or pty.spawn() dies with `posix_spawnp failed`. Two
// things break this in the standalone/Electron path and neither goes through
// bin/quilltap.js (so fix-node-pty-permissions.js never runs):
//   (a) tar/extract can drop the exec bit on the shipped prebuilds/*/spawn-helper.
//   (b) The launcher rebuilds node-pty for the runtime's Node ABI, which lands a
//       fresh build/Release/pty.node (node-pty's loader PREFERS build/Release over
//       prebuilds) but emits only the addon — not node-pty's separate spawn-helper
//       target. The helper then resolves to build/Release/spawn-helper, which is
//       absent. spawn-helper is a plain executable (no Node linkage), so the
//       prebuilt copy is ABI-independent and safe to reuse next to any pty.node.
// Best-effort and synchronous — must never block server startup.
function ensureSpawnHelper() {
  if (process.platform === 'win32') return; // conpty has no spawn-helper
  try {
    const nodePtyDir = path.join(__dirname, 'node_modules', 'node-pty');
    const prebuildsDir = path.join(nodePtyDir, 'prebuilds');
    const prebuiltHelper = path.join(prebuildsDir, `${process.platform}-${process.arch}`, 'spawn-helper');

    // (a) Restore the exec bit on every shipped prebuild helper.
    if (fs.existsSync(prebuildsDir)) {
      for (const entry of fs.readdirSync(prebuildsDir)) {
        const helper = path.join(prebuildsDir, entry, 'spawn-helper');
        if (fs.existsSync(helper)) {
          try { fs.chmodSync(helper, 0o755); } catch { /* best-effort */ }
        }
      }
    }

    // (b) Backfill build/Release|Debug with the prebuilt helper when an ABI
    // rebuild left a pty.node there without its spawn-helper sibling.
    for (const buildType of ['Release', 'Debug']) {
      const buildDir = path.join(nodePtyDir, 'build', buildType);
      const builtAddon = path.join(buildDir, 'pty.node');
      const builtHelper = path.join(buildDir, 'spawn-helper');
      if (fs.existsSync(builtHelper)) {
        try { fs.chmodSync(builtHelper, 0o755); } catch { /* best-effort */ }
      } else if (fs.existsSync(builtAddon) && fs.existsSync(prebuiltHelper)) {
        fs.copyFileSync(prebuiltHelper, builtHelper);
        fs.chmodSync(builtHelper, 0o755);
        console.log('[quilltap] node-pty: backfilled build/' + buildType + '/spawn-helper from prebuilds');
      }
    }
  } catch (err) {
    console.error('[quilltap] node-pty spawn-helper reconciliation skipped:', (err && err.message) || err);
  }
}
ensureSpawnHelper();

import('./dist/server/main.mjs').catch((err) => {
  console.error('[quilltap] Failed to load the server (dist/server/main.mjs):', (err && err.stack) || err);
  process.exit(1);
});
