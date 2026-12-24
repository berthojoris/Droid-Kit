import { CORE_VERSION } from '@omd/core';

export function main(argv: readonly string[]): number {
  if (argv.includes('--version')) {
    process.stdout.write(`${CORE_VERSION}\n`);
    return 0;
  }
  process.stderr.write('omd: no command selected\n');
  return 2;
}
