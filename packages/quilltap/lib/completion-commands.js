'use strict';

const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');
const { SHELLS, renderCompletion } = require('./cli/completion');

/**
 * `quilltap completion <shell>`: print the completion script for the shell,
 * generated from the command catalogue (lib/cli/completion.js).
 * `data`: `{ shell, script }`; text mode prints the script unchanged.
 */
async function completion(input) {
  const shell = input.args[0];

  if (!SHELLS.includes(shell)) {
    if (shell === undefined) {
      throw new CliUsageError('MISSING_ARGUMENT', 'Name a shell: quilltap completion bash|zsh|fish');
    }
    throw new CliUsageError('BAD_VALUE', `Unknown shell '${shell}'. Supported shells: bash, zsh, fish`);
  }

  let script;
  try {
    script = renderCompletion(shell);
  } catch (err) {
    throw new CliError('ERROR', `Could not write the completion script for ${shell}: ${err.message}`);
  }

  const o = out();
  if (!o.json) o.write(script);
  return { shell, script };
}

module.exports = {
  handlers: { completion },
};
