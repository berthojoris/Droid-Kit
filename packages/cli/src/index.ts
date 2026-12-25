import { CORE_VERSION } from '@droidkit/core';

import { wiredCommand } from './cli-wiring.js';
import { extendedCommand } from './extensions.js';
import { missionCli } from './mission.js';
import { operatorCommand } from './operator.js';
import { planCardCommand, type CliIo } from './plan-card.js';

export type { CliIo } from './plan-card.js';

const DEFAULT_IO: CliIo = {
  writeOut: (text) => process.stdout.write(text),
  writeErr: (text) => process.stderr.write(text),
};

export const run = async (argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<number> => {
  if (argv.length === 0) {
    io.writeErr('omd: no command selected\n');
    return 2;
  }
  if (argv.length === 1 && argv[0] === '--version') {
    io.writeOut(`${CORE_VERSION}\n`);
    return 0;
  }
  if (argv[0] === 'plan' && argv[1] === 'card') {
    return planCardCommand(argv.slice(2), io);
  }
  if (argv[0] === 'mission') {
    return missionCli(argv.slice(1), io);
  }
  const operator = await operatorCommand(argv, io);
  if (operator !== undefined) return operator;
  const wired = await wiredCommand(argv, io);
  if (wired !== undefined) return wired;
  const extended = await extendedCommand(argv, io);
  if (extended !== undefined) return extended;
  io.writeErr('omd: unknown command\n');
  return 2;
};

export const main = (argv: readonly string[]): Promise<number> => run(argv);
