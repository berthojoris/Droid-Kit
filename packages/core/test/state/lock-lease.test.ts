import { describe, expect, it } from 'vitest';

import {
  LeaseError,
  LockError,
  assertLeaseValid,
  isLeaseExpired,
  nextTaskLease,
  taskSchema,
  type Task,
} from '../../src/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';

const taskWith = (overrides: Record<string, unknown> = {}): Task =>
  taskSchema.parse({
    schemaVersion: 1,
    id: 'T009-lock',
    runId: RUN_ID,
    title: 'Claim the run',
    description: 'one writer per run directory',
    role: 'executor',
    status: 'leased',
    dependencies: [],
    writePaths: [],
    acceptanceCriteria: [],
    priority: 1,
    attempts: 0,
    maxAttempts: 2,
    createdAt: AT,
    updatedAt: AT,
    evidenceIds: [],
    ...overrides,
  });

const leased = (owner: string, fencingToken: number, expiresAt: string): Task =>
  taskWith({ lease: { owner, fencingToken, expiresAt } });

const lockFailure = (run: () => unknown): LockError => {
  try {
    run();
  } catch (error) {
    if (error instanceof LockError) return error;
    throw error;
  }
  throw new Error('expected the call to throw a LockError');
};

describe('task leases', () => {
  it('accepts a live lease for the recorded owner and token', () => {
    const task = leased('executor-1', 3, '2024-05-01T10:00:30.000Z');

    expect(assertLeaseValid(task, 'executor-1', 3, new Date(AT))).toEqual(task.lease);
  });

  it('rejects a missing, expired, foreign or stale claim', () => {
    const live = leased('executor-1', 3, '2024-05-01T10:00:30.000Z');
    const expired = leased('executor-1', 3, '2024-05-01T09:59:59.000Z');

    const cases: readonly {
      readonly name: string;
      readonly task: Task;
      readonly owner: string;
      readonly token: number;
      readonly reason: string;
    }[] = [
      { name: 'missing', task: taskWith(), owner: 'executor-1', token: 3, reason: 'missing' },
      {
        name: 'expired',
        task: expired,
        owner: 'executor-1',
        token: 3,
        reason: 'expired',
      },
      { name: 'owner', task: live, owner: 'executor-2', token: 3, reason: 'owner' },
      { name: 'token', task: live, owner: 'executor-1', token: 2, reason: 'fencing-token' },
    ];

    for (const testCase of cases) {
      const error = lockFailure(() =>
        assertLeaseValid(testCase.task, testCase.owner, testCase.token, new Date(AT)),
      );
      expect(error).toBeInstanceOf(LeaseError);
      expect({ name: testCase.name, code: error.code }).toEqual({
        name: testCase.name,
        code: 'lease-invalid',
      });
      expect(error).toMatchObject({ reason: testCase.reason });
    }
  });

  it('expires exactly at the recorded instant', () => {
    const task = leased('executor-1', 3, '2024-05-01T10:00:30.000Z');

    expect(isLeaseExpired(task, new Date('2024-05-01T10:00:29.999Z'))).toBe(false);
    expect(isLeaseExpired(task, new Date('2024-05-01T10:00:30.000Z'))).toBe(true);
    expect(isLeaseExpired(task, new Date('2024-05-01T10:00:31.000Z'))).toBe(true);
    expect(isLeaseExpired(taskWith(), new Date(AT))).toBe(true);
  });

  it('mints a lease that outranks the previous claim', () => {
    expect(nextTaskLease(taskWith(), 'executor-1', new Date(AT), 60_000)).toEqual({
      owner: 'executor-1',
      fencingToken: 1,
      expiresAt: '2024-05-01T10:01:00.000Z',
    });

    const retried = taskWith({
      attempts: 2,
      lease: { owner: 'executor-1', fencingToken: 5, expiresAt: '2024-05-01T09:00:00.000Z' },
    });
    expect(nextTaskLease(retried, 'executor-1', new Date(AT), 60_000)).toMatchObject({
      fencingToken: 6,
      expiresAt: '2024-05-01T10:01:00.000Z',
    });

    const attemptLeads = taskWith({
      attempts: 3,
      maxAttempts: 4,
      lease: { owner: 'executor-1', fencingToken: 2, expiresAt: '2024-05-01T09:00:00.000Z' },
    });
    expect(nextTaskLease(attemptLeads, 'executor-1', new Date(AT), 60_000).fencingToken).toBe(4);
  });

  it('refuses another owner while its lease is live', () => {
    const task = leased('executor-2', 3, '2024-05-01T10:00:30.000Z');

    const error = lockFailure(() => nextTaskLease(task, 'executor-1', new Date(AT), 60_000));

    expect(error).toMatchObject({ code: 'lease-invalid', reason: 'owner', taskId: 'T009-lock' });
  });

  it('lets the same owner renew a live lease and rejects invalid arguments', () => {
    const task = leased('executor-1', 3, '2024-05-01T10:00:30.000Z');

    expect(nextTaskLease(task, 'executor-1', new Date(AT), 60_000).fencingToken).toBe(4);

    const badOwner = lockFailure(() => nextTaskLease(taskWith(), '9lives', new Date(AT), 60_000));
    expect(badOwner).toMatchObject({ code: 'invalid-input' });
    const badTtl = lockFailure(() => nextTaskLease(taskWith(), 'executor-1', new Date(AT), 0));
    expect(badTtl).toMatchObject({ code: 'invalid-input' });
    const badInstant = lockFailure(() =>
      nextTaskLease(taskWith(), 'executor-1', new Date('nope'), 60_000),
    );
    expect(badInstant).toMatchObject({ code: 'invalid-input' });
  });
});
