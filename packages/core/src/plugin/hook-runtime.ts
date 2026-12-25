/**
 * Dependency-free source for the packaged hook entry point. It is intentionally conservative:
 * only exact Stop/SubagentStop events with a matching project-local run binding may continue, and
 * every failure path is a no-op. The workflow runtime owns that binding and the attempt counter.
 * SessionStart, and a prompt that names a DroidKit command, tell the model its session id, because
 * the runtime needs that id to create the binding and the model has no other way to learn it.
 */
export const HOOK_RUNTIME_SOURCE = String.raw`import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

const INPUT_LIMIT = 1048576;
const STATE_LIMIT = 65536;
const STATE_VERSION = 1;
const ALL_STATUSES = new Set([
  'created',
  'clarifying',
  'planning',
  'reviewing-plan',
  'planned',
  'ready',
  'executing',
  'verifying',
  'reviewing-code',
  'blocked',
  'failed',
  'cancelling',
  'cancelled',
  'completed',
]);
const ACTIVE_STATUSES = new Set([
  'clarifying',
  'planning',
  'reviewing-plan',
  'planned',
  'ready',
  'executing',
  'verifying',
  'reviewing-code',
]);
const PERMISSION_MODES = new Set(['off', 'spec', 'auto-low', 'auto-medium', 'auto-high']);
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.length > 0 && value.length <= 8192;
const isSession = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  !value.includes('\u0000') &&
  !value.includes('\r') &&
  !value.includes('\n');
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isOptionalText = (value) => value === undefined || isText(value);

const hash = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

const readInput = async () => {
  const chunks = [];
  let total = 0;
  let oversized = false;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > INPUT_LIMIT) {
      oversized = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  return { text: oversized ? '' : Buffer.concat(chunks).toString('utf8'), oversized };
};

const validStopInput = (input) => {
  if (!isRecord(input)) return false;
  if (input.hook_event_name !== 'Stop' && input.hook_event_name !== 'SubagentStop') return false;
  if (!isSession(input.session_id) || !isText(input.transcript_path) || !isText(input.cwd)) {
    return false;
  }
  if (!PERMISSION_MODES.has(input.permission_mode)) return false;
  if (typeof input.stop_hook_active !== 'boolean') return false;
  if (!isCount(input.tool_execution_count) || !isCount(input.elapsed_time)) return false;
  if (input.message_id !== undefined && !isSession(input.message_id)) return false;
  if (
    input.hook_event_name === 'SubagentStop' &&
    input.calling_session_id !== undefined &&
    !isSession(input.calling_session_id)
  ) {
    return false;
  }
  return true;
};

const readState = async (statePath) => {
  let info;
  try {
    info = await lstat(statePath);
  } catch {
    return null;
  }
  if (!info.isFile() || info.size > STATE_LIMIT) return null;

  let value;
  try {
    value = JSON.parse(await readFile(statePath, 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (value.schemaVersion !== STATE_VERSION) return null;
  if (!isSession(value.sessionId) || typeof value.runId !== 'string' || !RUN_ID.test(value.runId)) {
    return null;
  }
  if (!ALL_STATUSES.has(value.status)) return null;
  if (!isCount(value.pendingTasks) || value.pendingTasks > 10000) return null;
  if (value.cancelled !== undefined && typeof value.cancelled !== 'boolean') return null;

  const continuation = value.continuation;
  if (!isRecord(continuation)) return null;
  if (!isCount(continuation.attempts) || continuation.attempts > 100) return null;
  if (!isCount(continuation.maxAttempts) || continuation.maxAttempts > 100) return null;
  if (!isCount(continuation.cooldownMs) || continuation.cooldownMs > 3600000) return null;
  if (continuation.lastContinuationAt !== undefined) {
    if (typeof continuation.lastContinuationAt !== 'string') return null;
    if (!Number.isFinite(Date.parse(continuation.lastContinuationAt))) return null;
  }

  return {
    schemaVersion: STATE_VERSION,
    sessionId: value.sessionId,
    runId: value.runId,
    status: value.status,
    pendingTasks: value.pendingTasks,
    cancelled: value.cancelled === true,
    continuation: {
      attempts: continuation.attempts,
      maxAttempts: continuation.maxAttempts,
      cooldownMs: continuation.cooldownMs,
      lastContinuationAt: continuation.lastContinuationAt,
    },
  };
};

const blockReason = (state) => {
  return (
    'Continue the active DroidKit run ' +
    state.runId +
    '; ' +
    String(state.pendingTasks) +
    ' task(s) remain. Keep the same scope and do not start unrelated work.'
  );
};

const canContinue = (state, now) => {
  if (state.cancelled || !ACTIVE_STATUSES.has(state.status)) return false;
  if (state.pendingTasks === 0) return false;
  if (state.continuation.attempts >= state.continuation.maxAttempts) return false;
  if (state.continuation.lastContinuationAt !== undefined) {
    const last = Date.parse(state.continuation.lastContinuationAt);
    if (now - last < state.continuation.cooldownMs) return false;
  }
  return true;
};

const isCancelRequested = async (projectRoot, runId) => {
  try {
    await lstat(join(projectRoot, '.dk', 'runs', runId, 'cancel.intent'));
    return true;
  } catch (error) {
    return error?.code !== 'ENOENT';
  }
};

const announceSession = (input) => {
  if (!isRecord(input) || !isSession(input.session_id)) return;
  const event = input.hook_event_name;
  const wanted =
    event === 'SessionStart' ||
    (event === 'UserPromptSubmit' &&
      typeof input.prompt === 'string' &&
      /(^|[^a-z0-9])dk-[a-z]/i.test(input.prompt));
  if (!wanted) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: 'DroidKit session id: ' + input.session_id,
      },
    }) + '\n',
  );
};

const claimEvent = async (directory, eventId) => {
  try {
    await mkdir(directory, { recursive: true });
    const handle = await open(join(directory, eventId), 'wx', 0o600);
    await handle.close();
    return true;
  } catch {
    return false;
  }
};

const writeState = async (statePath, state) => {
  const temporary = statePath + '.tmp-' + String(process.pid) + '-' + String(Date.now());
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(state, null, 2) + '\n', 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, statePath);
};

const main = async () => {
  const inputResult = await readInput();
  if (inputResult.oversized || inputResult.text.length === 0) return;

  let input;
  try {
    input = JSON.parse(inputResult.text);
  } catch {
    return;
  }
  announceSession(input);
  if (!validStopInput(input) || input.stop_hook_active !== false) return;

  const projectRoot = process.env.DROID_PROJECT_DIR;
  if (typeof projectRoot !== 'string' || projectRoot.length === 0) return;

  const sessionHash = hash(input.session_id);
  const sessionsDirectory = join(projectRoot, '.dk', 'hooks', 'sessions');
  const statePath = join(sessionsDirectory, sessionHash + '.json');
  const initial = await readState(statePath);
  if (initial === null || initial.sessionId !== input.session_id) return;

  const now = Date.now();
  if (!canContinue(initial, now)) return;
  if (await isCancelRequested(projectRoot, initial.runId)) return;

  const eventId = hash(inputResult.text);
  const claimDirectory = join(sessionsDirectory, sessionHash + '.seen');
  if (!(await claimEvent(claimDirectory, eventId))) return;

  const lockPath = statePath + '.lock';
  try {
    await mkdir(lockPath);
  } catch {
    return;
  }

  try {
    const latest = await readState(statePath);
    if (latest === null || latest.sessionId !== input.session_id) return;
    if (!canContinue(latest, now)) return;

    const updated = {
      schemaVersion: STATE_VERSION,
      sessionId: latest.sessionId,
      runId: latest.runId,
      status: latest.status,
      pendingTasks: latest.pendingTasks,
      cancelled: latest.cancelled,
      continuation: {
        attempts: latest.continuation.attempts + 1,
        maxAttempts: latest.continuation.maxAttempts,
        cooldownMs: latest.continuation.cooldownMs,
        lastContinuationAt: new Date(now).toISOString(),
      },
    };
    await writeState(statePath, updated);
    const reason = blockReason(updated);
    process.stdout.write(JSON.stringify({ decision: 'block', reason: reason }) + '\n');
  } finally {
    await rmdir(lockPath).catch(() => undefined);
  }
};

main().catch(() => undefined);
`;
