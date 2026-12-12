'use strict';

/**
 * Turn a catalogue example ("quilltap docs read Notes a.md --instance Sandbox
 * > out.md") into the argv the CLI would get: the words after "quilltap",
 * quotes removed, redirections and anything after a pipe dropped. A
 * placeholder such as <message-id> stays one word.
 */
function exampleArgv(line) {
  const words = [];
  let cur = null;
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      if (cur === null) cur = '';
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur !== null) words.push(cur);
      cur = null;
      continue;
    }
    cur = (cur === null ? '' : cur) + ch;
  }
  if (cur !== null) words.push(cur);

  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '|' || w === '#') break;
    if (w === '<' || w === '>' || w === '>>') { i++; continue; }
    out.push(w);
  }
  if (out[0] !== 'quilltap') throw new Error(`example does not start with "quilltap": ${line}`);
  return out.slice(1);
}

module.exports = { exampleArgv };
