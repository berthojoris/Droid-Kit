#!/usr/bin/env node
import { readFile } from 'node:fs/promises';

const catalog = JSON.parse(
  await readFile(new URL('./catalog.json', import.meta.url), 'utf8'),
);
const args = process.argv.slice(2);
const command = args[0];

if (command === '--version' || command === 'version') {
  process.stdout.write('0.0.0\n');
} else if (command === 'catalog' || command === '--catalog') {
  process.stdout.write(JSON.stringify(catalog, null, 2) + '\n');
} else if (command === '--help' || command === 'help' || command === undefined) {
  process.stdout.write(
    'omd runtime 0.0.0\n' +
      'Usage: node runtime/omd.mjs <version|catalog>\n' +
      'This plugin runtime exposes generated metadata only; workflow commands are not yet implemented.\n',
  );
} else {
  process.stderr.write('unknown omd runtime command: ' + command + '\n');
  process.exitCode = 2;
}
