import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  LockHeldError,
  NodeLockFs,
  RUN_LOCK_FILE_NAME,
  acquireRunLock,
  lockRecordSchema,
  type ProcessProbe,
} from '../../src/index.js';

import { mutableClock } from './fake-lock-fs.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OWNER_A = '11111111-1111-4111-8111-111111111111';
const OWNER_B = '22222222-2222-4222-8222-222222222222';
const START = '2024-05-01T09:00:00.000Z';
const AT = '2024-05-01T10:00:00.000Z';
const EXPIRED_AT = '2024-05-01T10:05:00.000Z';
const HOST = 'test-host';
const PID = 4242;

let root: string;

const acquire = (clock: ReturnType<typeof mutableClock>, ownerId: string, probe?: ProcessProbe) =>
  acquireRunLock(root, {
    runId: RUN_ID,
    fs: new NodeLockFs(),
    clock,
    ownerId,
    hostname: HOST,
    pid: PID,
    processStartedAt: START,
    ...(probe === undefined ? {} : { probe }),
  });

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'omd lock '));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('NodeLockFs run lock', () => {
  it('creates, renews and releases a real lock without leaving guard files', async () => {
    const clock = mutableClock(AT);
    const handle = await acquire(clock, OWNER_A);

    const onDisk: unknown = JSON.parse(await readFile(path.join(root, RUN_LOCK_FILE_NAME), 'utf8'));
    expect(lockRecordSchema.parse(onDisk)).toEqual(handle.record);
    expect(await readdir(root)).toEqual([RUN_LOCK_FILE_NAME]);

    clock.set('2024-05-01T10:00:05.000Z');
    const renewed = await handle.renew();
    expect(renewed.heartbeatAt).toBe('2024-05-01T10:00:05.000Z');
    expect(await readdir(root)).toEqual([RUN_LOCK_FILE_NAME]);

    expect(await handle.release()).toEqual({ released: true });
    expect(await readdir(root)).toEqual([]);
  });

  it('refuses a live lock and atomically replaces a dead expired lock', async () => {
    const clock = mutableClock(AT);
    const first = await acquire(clock, OWNER_A);

    await expect(acquire(clock, OWNER_B)).rejects.toBeInstanceOf(LockHeldError);

    clock.set(EXPIRED_AT);
    const second = await acquire(clock, OWNER_B, () => Promise.resolve({ state: 'dead' }));

    expect(second.record.fencingToken).toBe(2);
    expect(second.record.ownerId).toBe(OWNER_B);
    const onDisk: unknown = JSON.parse(await readFile(path.join(root, RUN_LOCK_FILE_NAME), 'utf8'));
    expect(lockRecordSchema.parse(onDisk)).toEqual(second.record);
    await expect(first.renew()).rejects.toMatchObject({ code: 'lock-lost', reason: 'replaced' });
    await second.release();
  });

  it('serialises concurrent stale takeovers on the real filesystem', async () => {
    const clock = mutableClock(AT);
    await acquire(clock, OWNER_A);
    clock.set(EXPIRED_AT);

    const attempts = Array.from({ length: 6 }, () =>
      acquire(clock, randomUUID(), () => Promise.resolve({ state: 'dead' })),
    );
    const results = await Promise.allSettled(attempts);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(LockHeldError);
    }
    const onDisk: unknown = JSON.parse(await readFile(path.join(root, RUN_LOCK_FILE_NAME), 'utf8'));
    expect(lockRecordSchema.parse(onDisk)).toMatchObject({ fencingToken: 2 });
    expect(await readdir(root)).toEqual([RUN_LOCK_FILE_NAME]);
  });
});
