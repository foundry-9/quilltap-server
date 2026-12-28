'use strict';

const fs = require('fs');

// Jest globalTeardown — removes the templates the workers built for
// `startRealInstance(prefix, { template: true })`. The folder is made anew by
// every run's globalSetup, so a watch run never starts from a template that an
// edit to a migration or a repository has made stale.
module.exports = async function globalTeardown() {
  const dir = process.env.QUILLTAP_TEST_TEMPLATES;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.QUILLTAP_TEST_TEMPLATES;
};
