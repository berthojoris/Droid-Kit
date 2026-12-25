import type { CliIo } from './plan-card.js';

export const hasFlag = (args: readonly string[], name: string): boolean => args.includes(name);

export const flagValue = (args: readonly string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
};

export const emit = (io: CliIo, json: boolean, payload: unknown, text: string): void => {
  io.writeOut(json ? `${JSON.stringify(payload, null, 2)}\n` : text);
};

export const emitError = (
  io: CliIo,
  json: boolean,
  command: string,
  code: string,
  message: string,
): void => {
  io.writeErr(
    json ? `${JSON.stringify({ error: { code, message } })}\n` : `dk ${command}: ${message}\n`,
  );
};

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
