import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { PortError, realPathInside, type AgentSpec } from '@droidkit/core';

export const DEFAULT_EXEC_PROMPT_FILE_MAX_BYTES = 1_048_576;

const promptPathFor = async (spec: AgentSpec): Promise<string> => {
  if (path.isAbsolute(spec.promptRef)) return spec.promptRef;
  const candidate = path.resolve(spec.cwd, spec.promptRef);
  try {
    return await realPathInside(spec.cwd, candidate);
  } catch (cause) {
    throw new PortError('invalid-input', 'promptRef escapes the agent cwd', cause);
  }
};

/** Reads the prompt file named by the spec; a relative path must resolve inside the agent cwd. */
export const readAgentPrompt = async (spec: AgentSpec): Promise<string> => {
  const promptPath = await promptPathFor(spec);
  let text: string;
  try {
    text = await readFile(promptPath, 'utf8');
  } catch (cause) {
    throw new PortError('invalid-input', 'prompt file cannot be read', cause);
  }
  if (Buffer.byteLength(text, 'utf8') > DEFAULT_EXEC_PROMPT_FILE_MAX_BYTES) {
    throw new PortError('invalid-input', 'prompt file exceeds the one MiB boundary');
  }
  return text;
};
