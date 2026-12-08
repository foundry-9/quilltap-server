'use strict';

const fs = require('fs');
const path = require('path');
const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

/**
 * `quilltap completion <shell>`: print the completion script for the shell.
 * `data`: `{ shell, script }`; text mode prints the script unchanged.
 */
async function completion(input) {
  const shell = input.args[0];

  switch (shell) {
    case 'bash':
    case 'zsh':
    case 'fish':
      break;
    default:
      if (shell === undefined) {
        throw new CliUsageError('MISSING_ARGUMENT', 'Name a shell: quilltap completion bash|zsh|fish');
      }
      throw new CliUsageError('BAD_VALUE', `Unknown shell '${shell}'. Supported shells: bash, zsh, fish`);
  }

  // Load the appropriate template file
  const templatePath = path.join(__dirname, 'completion', `${shell}.template`);
  let template;
  try {
    template = fs.readFileSync(templatePath, 'utf-8');
  } catch (err) {
    throw new CliError('ERROR', `Could not load completion template for ${shell}: ${err.message}`);
  }

  // Print the template to stdout
  const o = out();
  if (!o.json) o.write(template);
  return { shell, script: template };
}

module.exports = {
  handlers: { completion },
};
