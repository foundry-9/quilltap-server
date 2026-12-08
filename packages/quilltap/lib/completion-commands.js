'use strict';

const fs = require('fs');
const path = require('path');

/** `quilltap completion <shell>`: print the completion script for the shell. */
async function completion(input) {
  const shell = input.args[0];

  switch (shell) {
    case 'bash':
    case 'zsh':
    case 'fish':
      break;
    default:
      console.error(
        shell === undefined
          ? 'Error: Name a shell: quilltap completion bash|zsh|fish'
          : `Error: Unknown shell '${shell}'. Supported shells: bash, zsh, fish`,
      );
      process.exit(1);
  }

  // Load the appropriate template file
  const templatePath = path.join(__dirname, 'completion', `${shell}.template`);
  let template;
  try {
    template = fs.readFileSync(templatePath, 'utf-8');
  } catch (err) {
    console.error(`Error: Could not load completion template for ${shell}: ${err.message}`);
    process.exit(1);
  }

  // Print the template to stdout
  process.stdout.write(template);
}

module.exports = {
  handlers: { completion },
};
