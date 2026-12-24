import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const chunks = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk);
}

let input;
try {
  input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
} catch {
  process.exit(0);
}

if (typeof input !== 'object' || input === null) {
  process.exit(0);
}

const base = process.env.DROID_PROJECT_DIR ?? process.cwd();
const logDir = join(base, '.omd');
await mkdir(logDir, { recursive: true });

const record = {
  capturedAt: new Date().toISOString(),
  event: input.hook_event_name,
  sessionId: input.session_id,
  cwd: input.cwd,
  permissionMode: input.permission_mode,
  toolName: input.tool_name,
  hasPrompt: typeof input.prompt === 'string',
  promptLength: typeof input.prompt === 'string' ? input.prompt.length : undefined,
  stopHookActive: input.stop_hook_active,
  toolExecutionCount: input.tool_execution_count,
  callingSessionId: input.calling_session_id,
  source: input.source,
  trigger: input.trigger,
  reason: input.reason,
  hasMessage: typeof input.message === 'string'
};

await appendFile(
  join(logDir, 'hook-events.jsonl'),
  `${JSON.stringify(record)}\n`,
  'utf8'
);
process.exit(0);
