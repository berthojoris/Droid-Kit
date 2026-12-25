import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { AgentSpec, EnginePort } from '@droidkit/core';
import type { ZodType, infer as Infer } from 'zod';

import { OperatorError } from '../operator.js';

export const READ_ONLY_LANE_TOOLS = ['Read', 'Grep', 'Glob', 'LS'] as const;
export const WRITER_LANE_TOOLS = [...READ_ONLY_LANE_TOOLS, 'Create', 'Edit', 'Execute'] as const;

const DEFAULT_LANE_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 2;
/** The turn status `droid exec` reports after it denied a tool call. */
const PERMISSION_DENIED = 'permission_rejected';

export interface LaneRuntime {
  readonly engine: EnginePort;
  readonly model?: string;
  readonly timeoutMs?: number;
}

export interface LaneRequest<S extends ZodType> {
  readonly role: AgentSpec['role'];
  readonly taskId: string;
  readonly cwd: string;
  readonly prompt: string;
  /** Describes the reply; the schema is what actually decides. */
  readonly schema: S;
  readonly writer?: boolean;
  /** Holds the short-lived prompt file; it is removed when the lane ends. */
  readonly directory: string;
  readonly signal: AbortSignal;
}

export interface LaneResult<T> {
  readonly value: T;
  readonly sessionId: string;
}

/** Finds the JSON object in a reply that may carry prose or a code fence around it. */
export const extractJsonObject = (text: string): unknown => {
  const end = text.lastIndexOf('}');
  let start = text.indexOf('{');
  for (let tries = 0; start !== -1 && start < end && tries < 50; tries += 1) {
    try {
      return JSON.parse(text.slice(start, end + 1)) as unknown;
    } catch {
      start = text.indexOf('{', start + 1);
    }
  }
  return undefined;
};

const turn = async (
  runtime: LaneRuntime,
  spec: AgentSpec,
  signal: AbortSignal,
): Promise<{ readonly sessionId: string; readonly text: string }> => {
  const ref = await runtime.engine.start(spec, signal);
  let text = '';
  let failure = 'the Droid session ended without a result';
  let passed = false;
  for await (const event of runtime.engine.events(ref, signal)) {
    if (event.type === 'message' && event.role === 'assistant') text = event.text;
    if (event.type === 'error') failure = event.message;
    if (event.type === 'result') {
      passed = event.status === 'pass';
      if (!passed && event.summary !== undefined) failure = event.summary;
    }
  }
  if (signal.aborted) throw new OperatorError('cancelled', 'the Droid session was cancelled');
  if (!passed) throw new OperatorError('blocked', `Droid session failed: ${failure}`);
  return { sessionId: ref.id, text };
};

/** Runs one bounded Droid session in its own process and accepts only a schema-valid reply. */
export const runLane = async <S extends ZodType>(
  runtime: LaneRuntime,
  request: LaneRequest<S>,
): Promise<LaneResult<Infer<S>>> => {
  await mkdir(request.directory, { recursive: true });
  const promptFile = path.join(request.directory, `prompt-${randomUUID()}.md`);
  let problem = '';
  let tools: readonly string[] = request.writer === true ? WRITER_LANE_TOOLS : READ_ONLY_LANE_TOOLS;
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const correction = problem === '' ? '' : `\n\n${problem}\n`;
      await writeFile(promptFile, `${request.prompt}${correction}`, { mode: 0o600 });
      const spec: AgentSpec = {
        role: request.role,
        cwd: request.cwd,
        allowedTools: [...tools],
        ...(request.writer === true ? { autonomy: 'low' as const } : {}),
        ...(runtime.model === undefined ? {} : { modelId: runtime.model }),
        timeoutMs: runtime.timeoutMs ?? DEFAULT_LANE_TIMEOUT_MS,
        taskId: request.taskId,
        promptRef: promptFile,
      };
      let reply;
      try {
        reply = await turn(runtime, spec, request.signal);
      } catch (error) {
        const denied = error instanceof OperatorError && error.message.includes(PERMISSION_DENIED);
        if (!denied || !tools.includes('Execute') || attempt === MAX_ATTEMPTS) throw error;
        // The denial stands: the retry gets fewer rights, never more.
        tools = tools.filter((tool) => tool !== 'Execute');
        problem =
          'An earlier session was stopped because the host denied a command. Files may already be ' +
          'changed. Finish with the file tools; you cannot run commands.';
        continue;
      }
      const { sessionId, text } = reply;
      const parsed = request.schema.safeParse(extractJsonObject(text));
      if (parsed.success) return { value: parsed.data, sessionId };
      const issues = parsed.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      problem = `Your previous reply was rejected: ${issues}. Reply again.`;
    }
  } finally {
    await rm(promptFile, { force: true });
  }
  throw new OperatorError(
    'blocked',
    `the ${request.role} session gave no usable reply. ${problem}`,
  );
};

/** Evidence identities need an id that starts with a letter; host session ids are UUIDs. */
export const reviewerSession = (sessionId: string): string =>
  `s-${sessionId.replace(/[^A-Za-z0-9_-]/g, '-')}`.slice(0, 64);
