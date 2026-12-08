#!/usr/bin/env node
'use strict';

// The command line is parsed once, against the command catalogue, and run by
// lib/cli/dispatch.js; every command, `start` (bare `quilltap`) included, is
// an entry in lib/cli/catalogue/. See docs/developer/CLI.md.
const { run } = require('../lib/cli/dispatch');
const { onPipeClosed } = require('../lib/cli/output');

run(process.argv.slice(2)).then(
  (code) => {
    // A command that left work running (the server, `logs -f`, `db --repl`)
    // keeps the process alive; only a failure sets the status.
    if (code) process.exitCode = code;
    // Once the command has finished, a reader that closed our output early
    // (`quilltap logs -f | head -1`) ends the process quietly with the
    // command's status; nothing more can be read.
    onPipeClosed(() => process.exit(process.exitCode || 0));
  },
  (err) => {
    console.error(`Error: ${err && err.message ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
