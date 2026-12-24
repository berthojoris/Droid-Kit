import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  LockCorruptError,
  LockError,
  LockHeldError,
  LockLostError,
  RUN_LOCK_FILE_NAME,
  RUN_LOCK_GUARD_FILE_NAME,
  acquireRunLock,
  lockRecordSchema,
  type AcquireRunLockOptions,
  type LockRecord,
  type ProcessProbe,
  type ProcessProbeResult,
  type RunLockHandle,
} from '../../src/index.js';

import { FakeLockFs, mutableClock, type MutableClock } from './fake-lock-fs.js';

const ROOT = resolve('/fake/runs/run-1');
const LOCK_PATH = join(ROOT, RUN_LOCK_FILE_NAME);
const GUARD_PATH = join(ROOT, RUN_LOCK_GUARD_FILE_NAME);
const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OWNER_A = '11111111-1111-4111-8111-111111111111';
const OWNER_B = '22222222-2222-4222-8222-222222222222';
const HOST = 'build-host';
const PID = 4242;
const START_A = '2024-05-01T09:00:00.000Z';
const AT = '2024-05-01T10:00:00.000Z';
const EXPIRED_AT = '2024-05-01T10:05:00.000Z';

const acquire = (
  fs: FakeLockFs,
  clock: MutableClock,
  overrides: Partial<AcquireRunLockOptions> = {},
): Promise<RunLockHandle> =>
  acquireRunLock(ROOT, {
    runId: RUN_ID,
    fs,
    clock,
    hostname: HOST,
    pid: PID,
    ownerId: OWNER_A,
    ...overrides,
  });

const failure = async (promise: Promise<unknown>): Promise<LockError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LockError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with a LockError');
};

const lockText = (fs: FakeLockFs): string => fs.files.get(LOCK_PATH) ?? '';

const lockUnlinks = (fs: FakeLockFs): readonly string[] =>
  fs.unlinked.filter((path) => path !== GUARD_PATH);

const readLock = (fs: FakeLockFs): unknown => {
  const raw: unknown = JSON.parse(lockText(fs));
  return lockRecordSchema.parse(raw);
};

const probeResult = (result: ProcessProbeResult): Promise<ProcessProbeResult> =>
  Promise.resolve(result);

const writeGuard = (fs: FakeLockFs, overrides: Record<string, unknown> = {}): void => {
  fs.files.set(
    GUARD_PATH,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        ownerId: OWNER_B,
        hostname: HOST,
        pid: PID,
        processStartedAt: START_A,
        createdAt: AT,
        expiresAt: '2024-05-01T10:00:10.000Z',
        ...overrides,
      },
      null,
      2,
    )}\n`,
  );
};

describe('run lock acquisition', () => {
  it('creates a valid lock and refuses a second acquirer', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);

    const handle = await acquire(fs, clock);

    expect(handle.path).toBe(LOCK_PATH);
    expect(handle.record).toEqual({
      schemaVersion: 1,
      runId: RUN_ID,
      ownerId: OWNER_A,
      fencingToken: 1,
      hostname: HOST,
      pid: PID,
      processStartedAt: null,
      acquiredAt: AT,
      heartbeatAt: AT,
      expiresAt: '2024-05-01T10:00:30.000Z',
    });
    expect(readLock(fs)).toEqual(handle.record);
    expect(fs.syncedFiles).toContain(LOCK_PATH);
    expect(fs.syncedDirectories).toContain(ROOT);

    const error = await failure(acquire(fs, clock, { ownerId: OWNER_B }));
    expect(error).toBeInstanceOf(LockHeldError);
    expect(error).toMatchObject({ code: 'lock-held', reason: 'unexpired' });
    if (!(error instanceof LockHeldError)) throw new Error('expected a LockHeldError');
    expect(error.owner).toEqual({
      ownerId: OWNER_A,
      hostname: HOST,
      pid: PID,
      fencingToken: 1,
      acquiredAt: AT,
      expiresAt: '2024-05-01T10:00:30.000Z',
    });
    expect(error.message).not.toContain('schemaVersion');
    expect(readLock(fs)).toEqual(handle.record);
  });

  it('leaves exactly one holder out of ten concurrent acquires', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);

    const attempts = Array.from({ length: 10 }, () =>
      acquire(fs, clock, { ownerId: randomUUID() }),
    );
    const results = await Promise.allSettled(attempts);

    let winners = 0;
    let refused = 0;
    for (const result of results) {
      if (result.status === 'fulfilled') {
        winners += 1;
      } else {
        refused += 1;
        expect(result.reason).toBeInstanceOf(LockHeldError);
      }
    }
    expect({ winners, refused }).toEqual({ winners: 1, refused: 9 });
    expect(readLock(fs)).toMatchObject({ fencingToken: 1 });
    expect(fs.createdExclusively.filter((path) => path === LOCK_PATH)).toHaveLength(1);
  });

  it('serialises concurrent stale takeovers into one winner', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    await acquire(fs, clock, { processStartedAt: START_A });

    clock.set(EXPIRED_AT);
    const attempts = Array.from({ length: 8 }, () =>
      acquire(fs, clock, {
        ownerId: randomUUID(),
        processStartedAt: START_A,
        probe: () => probeResult({ state: 'dead' }),
      }),
    );
    const results = await Promise.allSettled(attempts);

    const winners = results.filter((result) => result.status === 'fulfilled');
    const losers = results.filter((result) => result.status === 'rejected');
    expect({ winners: winners.length, losers: losers.length }).toEqual({ winners: 1, losers: 7 });
    for (const loser of results) {
      if (loser.status === 'rejected') expect(loser.reason).toBeInstanceOf(LockHeldError);
    }
    expect(readLock(fs)).toMatchObject({ fencingToken: 2 });
    expect(fs.files.has(GUARD_PATH)).toBe(false);
    expect([...fs.files.keys()].some((path) => path.includes('.stale-'))).toBe(false);
  });

  it('steals an expired lock whose owner is dead and increments the token', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const first = await acquire(fs, clock);

    clock.set(EXPIRED_AT);
    const stolen = await acquire(fs, clock, {
      ownerId: OWNER_B,
      probe: () => probeResult({ state: 'dead' }),
    });

    expect(stolen.record.fencingToken).toBe(2);
    expect(stolen.record.ownerId).toBe(OWNER_B);
    expect(readLock(fs)).toEqual(stolen.record);
    const replacement = fs.renames.find((entry) => entry.to === LOCK_PATH);
    expect(replacement?.from.startsWith(`${LOCK_PATH}.`)).toBe(true);
    expect(fs.files.has(replacement?.from as string)).toBe(false);
    expect(lockUnlinks(fs)).toEqual([]);

    const lost = await failure(first.renew());
    expect(lost).toMatchObject({ code: 'lock-lost', reason: 'replaced' });
  });

  it('refuses an expired lock whose owner is still running', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const handle = await acquire(fs, clock, { processStartedAt: START_A });

    clock.set(EXPIRED_AT);
    const probe: ProcessProbe = () => probeResult({ state: 'alive', startedAt: START_A });
    const error = await failure(acquire(fs, clock, { ownerId: OWNER_B, probe }));

    expect(error).toBeInstanceOf(LockHeldError);
    expect(error).toMatchObject({ reason: 'live-owner' });
    expect(readLock(fs)).toEqual(handle.record);
    expect(fs.renames).toEqual([]);
  });

  it('steals a lock whose pid was reused by a different start instant', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    await acquire(fs, clock, { processStartedAt: START_A });

    clock.set(EXPIRED_AT);
    const probe: ProcessProbe = () =>
      probeResult({ state: 'alive', startedAt: '2024-05-01T09:30:00.000Z' });
    const stolen = await acquire(fs, clock, { ownerId: OWNER_B, probe });

    expect(stolen.record.fencingToken).toBe(2);
    expect(stolen.record.ownerId).toBe(OWNER_B);
  });

  it('fails closed when the owner cannot be verified', async () => {
    const cases: readonly {
      readonly name: string;
      readonly hostname?: string;
      readonly probe?: ProcessProbe;
      readonly recordedStart?: string;
      readonly reason: string;
    }[] = [
      {
        name: 'alive owner without a recorded start instant',
        recordedStart: START_A,
        probe: () => probeResult({ state: 'alive', startedAt: null }),
        reason: 'unverified-owner',
      },
      {
        name: 'liveness unknown',
        recordedStart: START_A,
        probe: () => probeResult({ state: 'unknown' }),
        reason: 'unverified-owner',
      },
      {
        name: 'probe failure',
        recordedStart: START_A,
        probe: () => {
          throw new Error('probe unavailable');
        },
        reason: 'unverified-owner',
      },
      {
        name: 'lock from another host',
        hostname: 'other-host',
        recordedStart: START_A,
        reason: 'foreign-host',
      },
    ];

    for (const testCase of cases) {
      const fs = new FakeLockFs();
      const clock = mutableClock(AT);
      await acquire(fs, clock, {
        processStartedAt: testCase.recordedStart ?? null,
        ...(testCase.hostname === undefined ? {} : { hostname: testCase.hostname }),
      });

      clock.set(EXPIRED_AT);
      let probed = false;
      const probe: ProcessProbe = (pid, startedAt) => {
        probed = true;
        return testCase.probe === undefined
          ? probeResult({ state: 'dead' })
          : testCase.probe(pid, startedAt);
      };
      const error = await failure(acquire(fs, clock, { ownerId: OWNER_B, probe }));

      expect(error).toBeInstanceOf(LockHeldError);
      if (!(error instanceof LockHeldError)) throw new Error('expected a LockHeldError');
      expect({ name: testCase.name, reason: error.reason }).toEqual({
        name: testCase.name,
        reason: testCase.reason,
      });
      expect({ name: testCase.name, probed }).toEqual({
        name: testCase.name,
        probed: testCase.hostname === undefined,
      });
      expect(fs.renames).toEqual([]);
    }
  });

  it('recovers an expired guard only when its owner is provably gone', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    await acquire(fs, clock, { processStartedAt: START_A });

    clock.set(EXPIRED_AT);
    writeGuard(fs);
    const stolen = await acquire(fs, clock, {
      ownerId: OWNER_B,
      processStartedAt: START_A,
      probe: () => probeResult({ state: 'dead' }),
    });

    expect(stolen.record.fencingToken).toBe(2);
    expect(fs.files.has(GUARD_PATH)).toBe(false);
  });

  it('recovers a guard leaked by the same process without probing a live peer', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const handle = await acquire(fs, clock, { processStartedAt: START_A });

    clock.set(EXPIRED_AT);
    const staleOwner = {
      ...handle.record,
      ownerId: OWNER_B,
      pid: 9999,
      processStartedAt: START_A,
      expiresAt: '2024-05-01T10:00:30.000Z',
    };
    fs.files.set(LOCK_PATH, `${JSON.stringify(staleOwner, null, 2)}\n`);
    writeGuard(fs, {
      ownerId: OWNER_A,
      pid: PID,
      processStartedAt: START_A,
      createdAt: AT,
      expiresAt: '2024-05-01T10:00:10.000Z',
    });

    let probed = false;
    const stolen = await acquire(fs, clock, {
      ownerId: OWNER_A,
      processStartedAt: START_A,
      probe: () => {
        probed = true;
        return probeResult({ state: 'dead' });
      },
    });

    expect(stolen.record.fencingToken).toBe(2);
    expect(probed).toBe(true);
    expect(fs.files.has(GUARD_PATH)).toBe(false);
  });

  it('leaves an unreadable guard in place and fails closed', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    await acquire(fs, clock, { processStartedAt: START_A });
    const before = lockText(fs);
    fs.files.set(GUARD_PATH, 'not a guard');

    clock.set(EXPIRED_AT);
    const error = await failure(
      acquire(fs, clock, {
        ownerId: OWNER_B,
        probe: () => probeResult({ state: 'dead' }),
      }),
    );

    expect(error).toMatchObject({ code: 'lock-corrupt' });
    expect(fs.files.get(GUARD_PATH)).toBe('not a guard');
    expect(lockText(fs)).toBe(before);
  });
});

describe('run lock corruption', () => {
  it('refuses a malformed or unsupported record and leaves it byte-identical', async () => {
    const cases: readonly {
      readonly name: string;
      readonly write: (fs: FakeLockFs) => void;
      readonly reason: string;
    }[] = [
      {
        name: 'not json',
        write: (fs) => fs.files.set(LOCK_PATH, '{ not json'),
        reason: 'not-json',
      },
      {
        name: 'unsupported schema version',
        write: (fs) => {
          const record = readLock(fs) as Record<string, unknown>;
          fs.files.set(LOCK_PATH, JSON.stringify({ ...record, schemaVersion: 2 }, null, 2));
        },
        reason: 'schema-version',
      },
      {
        name: 'missing members',
        write: (fs) => fs.files.set(LOCK_PATH, JSON.stringify({ schemaVersion: 1, runId: RUN_ID })),
        reason: 'schema',
      },
      {
        name: 'extra members',
        write: (fs) => {
          const record = readLock(fs) as Record<string, unknown>;
          fs.files.set(LOCK_PATH, JSON.stringify({ ...record, stolen: true }, null, 2));
        },
        reason: 'schema',
      },
      {
        name: 'directory in place of the record',
        write: (fs) => {
          fs.files.delete(LOCK_PATH);
          fs.directories.add(LOCK_PATH);
        },
        reason: 'not-a-file',
      },
    ];

    for (const testCase of cases) {
      const fs = new FakeLockFs();
      const clock = mutableClock(AT);
      await acquire(fs, clock);
      testCase.write(fs);
      const before = fs.files.get(LOCK_PATH);
      const directoriesBefore = new Set(fs.directories);

      const error = await failure(acquire(fs, clock, { ownerId: OWNER_B }));

      expect(error).toBeInstanceOf(LockCorruptError);
      if (!(error instanceof LockCorruptError)) throw new Error('expected a LockCorruptError');
      expect({ name: testCase.name, reason: error.reason }).toEqual({
        name: testCase.name,
        reason: testCase.reason,
      });
      expect({ name: testCase.name, text: fs.files.get(LOCK_PATH) }).toEqual({
        name: testCase.name,
        text: before,
      });
      expect({ name: testCase.name, directories: [...fs.directories] }).toEqual({
        name: testCase.name,
        directories: [...directoriesBefore],
      });
      expect(fs.renames).toEqual([]);
      expect(fs.unlinked).toEqual([]);
    }
  });
});

describe('run lock renewal', () => {
  it('fails closed while a newer writer holds the guard', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const handle = await acquire(fs, clock);
    const before = lockText(fs);
    writeGuard(fs);

    const error = await failure(handle.renew());

    expect(error).toMatchObject({ code: 'lock-contended' });
    expect(lockText(fs)).toBe(before);
    fs.files.delete(GUARD_PATH);
    expect(await handle.renew()).toMatchObject({ heartbeatAt: AT });
  });

  it('extends the expiry through a temp file that is renamed into place', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const handle = await acquire(fs, clock);

    clock.set('2024-05-01T10:00:10.000Z');
    const renewed = await handle.renew(60_000);

    expect(renewed).toEqual({
      ...handle.record,
      heartbeatAt: '2024-05-01T10:00:10.000Z',
      expiresAt: '2024-05-01T10:01:10.000Z',
    });
    const tempFiles = fs.syncedFiles.filter(
      (path) => path.startsWith(`${LOCK_PATH}.`) && path.endsWith('.tmp'),
    );
    expect(tempFiles).toHaveLength(1);
    expect(fs.renames).toEqual([{ from: tempFiles[0], to: LOCK_PATH }]);
    expect(fs.files.has(tempFiles[0] as string)).toBe(false);
    expect(readLock(fs)).toEqual(renewed);
    expect(handle.record).toEqual(renewed);
  });

  it('reports a lost claim without rewriting a replacement', async () => {
    const cases: readonly {
      readonly name: string;
      readonly patch: (record: LockRecord) => LockRecord;
    }[] = [
      { name: 'owner replaced', patch: (record) => ({ ...record, ownerId: OWNER_B }) },
      { name: 'token replaced', patch: (record) => ({ ...record, fencingToken: 2 }) },
    ];

    for (const testCase of cases) {
      const fs = new FakeLockFs();
      const clock = mutableClock(AT);
      const handle = await acquire(fs, clock);
      const replacementText = `${JSON.stringify(testCase.patch(handle.record), null, 2)}\n`;
      fs.files.set(LOCK_PATH, replacementText);

      const error = await failure(handle.renew());

      expect(error).toBeInstanceOf(LockLostError);
      if (!(error instanceof LockLostError)) throw new Error('expected a LockLostError');
      expect({ name: testCase.name, reason: error.reason, token: error.fencingToken }).toEqual({
        name: testCase.name,
        reason: 'replaced',
        token: 1,
      });
      expect({ name: testCase.name, text: fs.files.get(LOCK_PATH) }).toEqual({
        name: testCase.name,
        text: replacementText,
      });
      expect(fs.renames).toEqual([]);
      expect(lockUnlinks(fs)).toEqual([]);
    }
  });

  it('reports an expired or missing claim and writes nothing', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const handle = await acquire(fs, clock);
    const before = fs.files.get(LOCK_PATH);

    clock.set('2024-05-01T11:00:00.000Z');
    const expired = await failure(handle.renew());
    expect(expired).toMatchObject({ reason: 'expired' });
    expect(fs.files.get(LOCK_PATH)).toBe(before);
    expect(fs.renames).toEqual([]);

    fs.files.delete(LOCK_PATH);
    const missing = await failure(handle.renew());
    expect(missing).toMatchObject({ reason: 'missing' });
    expect(fs.files.has(LOCK_PATH)).toBe(false);
  });
});

describe('run lock release', () => {
  it('removes its own claim and stays safe when repeated', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const handle = await acquire(fs, clock);

    expect(await handle.release()).toEqual({ released: true });
    expect(fs.files.has(LOCK_PATH)).toBe(false);
    expect(await handle.release()).toEqual({ released: false, reason: 'absent' });
    expect(await failure(handle.renew())).toMatchObject({ reason: 'released' });
  });

  it('never deletes a replacement lock', async () => {
    const cases: readonly {
      readonly name: string;
      readonly patch: (record: LockRecord) => LockRecord;
    }[] = [
      { name: 'owner replaced', patch: (record) => ({ ...record, ownerId: OWNER_B }) },
      { name: 'token replaced', patch: (record) => ({ ...record, fencingToken: 2 }) },
    ];

    for (const testCase of cases) {
      const fs = new FakeLockFs();
      const clock = mutableClock(AT);
      const handle = await acquire(fs, clock);
      const replacementText = `${JSON.stringify(testCase.patch(handle.record), null, 2)}\n`;
      fs.files.set(LOCK_PATH, replacementText);

      expect({ name: testCase.name, outcome: await handle.release() }).toEqual({
        name: testCase.name,
        outcome: { released: false, reason: 'not-owner' },
      });
      expect({ name: testCase.name, text: fs.files.get(LOCK_PATH) }).toEqual({
        name: testCase.name,
        text: replacementText,
      });
      expect(lockUnlinks(fs)).toEqual([]);
    }
  });

  it('refuses to delete a record it cannot read', async () => {
    const fs = new FakeLockFs();
    const clock = mutableClock(AT);
    const handle = await acquire(fs, clock);
    fs.files.set(LOCK_PATH, 'not a lock');

    expect(await handle.release()).toEqual({ released: false, reason: 'corrupt' });
    expect(fs.files.get(LOCK_PATH)).toBe('not a lock');
  });
});

describe('run lock boundaries', () => {
  it('rejects a relative root before touching the filesystem', async () => {
    const fs = new FakeLockFs();

    const error = await failure(acquireRunLock('relative/run', { runId: RUN_ID, fs }));

    expect(error).toMatchObject({ code: 'invalid-input' });
    expect(fs.directories.size).toBe(0);
    expect(fs.files.size).toBe(0);
  });

  it('rejects an invalid run id or ttl', async () => {
    const fs = new FakeLockFs();
    const badRunId = await failure(acquireRunLock(ROOT, { runId: 'run-1', fs }));
    expect(badRunId).toMatchObject({ code: 'invalid-input' });

    const badTtl = await failure(acquire(fs, mutableClock(AT), { ttlMs: 0 }));
    expect(badTtl).toMatchObject({ code: 'invalid-input' });
    expect(await failure(acquire(fs, mutableClock(AT), { ttlMs: 1.5 }))).toMatchObject({
      code: 'invalid-input',
    });
  });

  it('never reaches a shell or a child process', async () => {
    const source = await readFile(new URL('../../src/state/lock.ts', import.meta.url), 'utf8');

    expect(source).not.toMatch(/child_process/);
    expect(source).not.toMatch(/\bspawn(?:Sync)?\s*\(/);
    expect(source).not.toMatch(/\bexecSync\s*\(/);
    expect(source).not.toMatch(/shell\s*:\s*true/);
  });
});
