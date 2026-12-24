import { describe, expect, it } from 'vitest';

import { RUN_STATUSES, runSchema } from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const run = runSchema.parse(loadValidFixture('run.v1.json'));

describe('runSchema', () => {
  it('accepts the v1 fixture', () => {
    expect(run.schemaVersion).toBe(1);
    expect(run.status).toBe('executing');
    expect(run.budget?.maxWorkers).toBe(3);
  });

  it('accepts every documented run status', () => {
    for (const status of RUN_STATUSES) {
      expect(runSchema.safeParse({ ...run, status }).success).toBe(true);
    }
  });

  it('rejects unknown keys', () => {
    expect(runSchema.safeParse({ ...run, ownerPid: 4312 }).success).toBe(false);
  });

  it('rejects an undocumented status', () => {
    expect(runSchema.safeParse({ ...run, status: 'done' }).success).toBe(false);
  });

  it('rejects a negative planRevision', () => {
    expect(runSchema.safeParse({ ...run, planRevision: -1 }).success).toBe(false);
  });

  it('rejects a non-integer planRevision', () => {
    expect(runSchema.safeParse({ ...run, planRevision: 1.5 }).success).toBe(false);
  });

  it('rejects a relative projectRoot', () => {
    expect(runSchema.safeParse({ ...run, projectRoot: 'omd-project' }).success).toBe(false);
  });

  it('rejects a non-UTC createdAt', () => {
    expect(runSchema.safeParse({ ...run, createdAt: '2024-05-01T10:00:00+02:00' }).success).toBe(
      false,
    );
  });

  it('rejects updatedAt earlier than createdAt', () => {
    expect(runSchema.safeParse({ ...run, updatedAt: '2024-04-30T23:59:59Z' }).success).toBe(false);
  });

  it('rejects an unsupported schema version', () => {
    expect(runSchema.safeParse({ ...run, schemaVersion: 2 }).success).toBe(false);
  });

  it('rejects a budget above the documented worker cap', () => {
    expect(runSchema.safeParse({ ...run, budget: { maxWorkers: 9 } }).success).toBe(false);
  });

  it('rejects unknown keys inside the budget', () => {
    expect(runSchema.safeParse({ ...run, budget: { maxWorkers: 3, tokenCap: 10 } }).success).toBe(
      false,
    );
  });
});
