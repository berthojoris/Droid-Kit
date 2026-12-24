import { describe, expect, it } from 'vitest';

import {
  AGENT_BACKENDS,
  AGENT_STATUSES,
  agentRecordSchema,
  agentSpecSchema,
} from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const spec = agentSpecSchema.parse(loadValidFixture('agent-spec.v1.json'));
const record = agentRecordSchema.parse(loadValidFixture('agent-record.v1.json'));

describe('agentSpecSchema', () => {
  it('accepts the v1 fixture', () => {
    expect(spec.role).toBe('executor');
    expect(spec.allowedTools).toEqual(['Read', 'Edit', 'Bash']);
  });

  it('accepts a spec with only the required fields', () => {
    expect(
      agentSpecSchema.safeParse({
        role: 'explore',
        cwd: '/work/omd-project',
        allowedTools: ['Read'],
        timeoutMs: 300_000,
        taskId: 'T008-journal',
        promptRef: 'prompts/explore.md',
      }).success,
    ).toBe(true);
  });

  it('rejects duplicate allowed tools', () => {
    expect(agentSpecSchema.safeParse({ ...spec, allowedTools: ['Read', 'Read'] }).success).toBe(
      false,
    );
  });

  it('rejects a non-positive timeout', () => {
    expect(agentSpecSchema.safeParse({ ...spec, timeoutMs: 0 }).success).toBe(false);
  });

  it('rejects a relative cwd', () => {
    expect(agentSpecSchema.safeParse({ ...spec, cwd: 'worktrees/t007' }).success).toBe(false);
  });

  it('rejects an undocumented role', () => {
    expect(agentSpecSchema.safeParse({ ...spec, role: 'sales' }).success).toBe(false);
  });

  it('rejects arbitrary environment variables', () => {
    expect(
      agentSpecSchema.safeParse({ ...spec, env: { DROID_API_KEY: 'should-not-be-here' } }).success,
    ).toBe(false);
  });
});

describe('agentRecordSchema', () => {
  it('accepts the v1 fixture', () => {
    expect(record.sessionRef.backend).toBe('sdk');
    expect(record.endedAt).toBeUndefined();
  });

  it('accepts every documented backend', () => {
    for (const backend of AGENT_BACKENDS) {
      expect(agentRecordSchema.safeParse({ ...record, backend }).success, backend).toBe(true);
    }
  });

  it('accepts every documented agent status', () => {
    for (const status of AGENT_STATUSES) {
      expect(agentRecordSchema.safeParse({ ...record, status }).success, status).toBe(true);
    }
  });

  it('rejects a native Task session ref because it is not resumable', () => {
    expect(
      agentRecordSchema.safeParse({
        ...record,
        backend: 'native-task',
        sessionRef: { id: 'sess-4f2b', backend: 'native-task' },
      }).success,
    ).toBe(false);
  });

  it('rejects endedAt earlier than startedAt', () => {
    expect(
      agentRecordSchema.safeParse({ ...record, endedAt: '2024-05-01T10:05:00Z' }).success,
    ).toBe(false);
  });

  it('rejects an empty session id', () => {
    expect(
      agentRecordSchema.safeParse({ ...record, sessionRef: { id: '', backend: 'sdk' } }).success,
    ).toBe(false);
  });

  it('rejects arbitrary environment variables', () => {
    expect(
      agentRecordSchema.safeParse({ ...record, env: { DROID_API_KEY: 'should-not-be-here' } })
        .success,
    ).toBe(false);
  });
});
