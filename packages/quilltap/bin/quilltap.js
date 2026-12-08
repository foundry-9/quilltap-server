#!/usr/bin/env node
'use strict';

// The command line is parsed once, against the command catalogue, and run by
// lib/cli/dispatch.js; every command, `start` (bare `quilltap`) included, is
// an entry in lib/cli/catalogue/. See docs/developer/CLI.md.
const { run } = require('../lib/cli/dispatch');

run(process.argv.slice(2)).then(
  (code) => {
    // A command that left work running (the server, `logs -f`, `db --repl`)
    // keeps the process alive; only a failure sets the status.
    if (code) process.exitCode = code;
  },
  (err) => {
    console.error(`Error: ${err && err.message ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
