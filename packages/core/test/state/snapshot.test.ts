import { readdir, readFile, writeFile } from 'node:fs/promises';

import { afterEach, describe, expect, it } from 'vitest';

import {
  JournalError,
  NodeJournalFs,
  SNAPSHOT_FILE_NAME,
  SnapshotMismatchError,
  SnapshotStore,
  snapshotSchema,
} from '../../src/index.js';

import {
  RUN_ID,
  TempRoots,
  fixedClock,
  openJournal,
  rejection,
  runCreatedDraft,
  runTransitionDraft,
  taskCreatedDraft,
} from './helpers.js';

const roots = new TempRoots();

afterEach(async () => {
  await roots.cleanup();
});

const storeFor = (root: string, iso = '2024-05-02T00:00:00.000Z'): SnapshotStore =>
  new SnapshotStore({ root, fs: new NodeJournalFs(), clock: fixedClock(iso) });

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

describe('snapshot', () => {
  it('round-trips the projection', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root, clock: fixedClock('2024-05-01T10:00:00.000Z') });
    await journal.append(runCreatedDraft(), 0);
    await journal.append(taskCreatedDraft('T008-journal'), 1);
    const store = storeFor(root);

    const written = await store.writeSnapshot(journal.replay());
    const read = await store.readSnapshot({
      runId: RUN_ID,
      revision: 2,
      lastEventHash: journal.lastHash,
    });

    expect(read).toEqual(written.snapshot);
    expect(snapshotSchema.parse(parseJson(await readFile(store.path, 'utf8')))).toEqual(read);
    expect(read).toMatchObject({
      schemaVersion: 1,
      runId: RUN_ID,
      revision: 2,
      lastEventHash: journal.lastHash,
      generatedAt: '2024-05-02T00:00:00.000Z',
      agentIds: [],
      evidenceIds: [],
    });
    expect(read.tasks.map((task) => task.id)).toEqual(['T008-journal']);
    expect(read.run?.status).toBe('created');
  });

  it('replaces the previous snapshot atomically and leaves no temp files', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    const store = storeFor(root);

    await journal.append(runCreatedDraft(), 0);
    const first = await store.writeSnapshot(journal.replay());
    await journal.append(runTransitionDraft('created', 'clarifying'), 1);
    const second = await store.writeSnapshot(journal.replay());

    expect(first.snapshot.revision).toBe(1);
    expect(second.snapshot.revision).toBe(2);
    expect((await store.readSnapshot({ revision: 2 })).revision).toBe(2);
    const entries = await readdir(root);
    expect(entries.sort()).toEqual(['events.jsonl', SNAPSHOT_FILE_NAME]);
  });

  it('rejects a stale revision, hash or run id', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    const store = storeFor(root);
    await store.writeSnapshot(journal.replay());

    const staleRevision = await rejection(store.readSnapshot({ revision: 7 }));
    expect(staleRevision).toBeInstanceOf(SnapshotMismatchError);
    expect(staleRevision).toMatchObject({ code: 'snapshot-mismatch', reason: 'revision' });

    const staleHash = await rejection(store.readSnapshot({ lastEventHash: 'a'.repeat(64) }));
    expect(staleHash).toMatchObject({ reason: 'hash' });

    const foreignRun = await rejection(
      store.readSnapshot({ runId: '00000000-0000-4000-8000-000000000000' }),
    );
    expect(foreignRun).toMatchObject({ reason: 'run' });
  });

  it('rejects a missing snapshot', async () => {
    const root = await roots.create();
    const error = await rejection(storeFor(root).readSnapshot());
    expect(error).toMatchObject({ code: 'snapshot-mismatch', reason: 'missing' });
  });

  it('rejects a snapshot that is not JSON', async () => {
    const root = await roots.create();
    const store = storeFor(root);
    await writeFile(store.path, '{ not json', 'utf8');

    expect(await rejection(store.readSnapshot())).toMatchObject({ reason: 'malformed' });
  });

  it('rejects a snapshot that fails the schema', async () => {
    const root = await roots.create();
    const store = storeFor(root);
    await writeFile(store.path, JSON.stringify({ schemaVersion: 1, runId: RUN_ID }), 'utf8');

    expect(await rejection(store.readSnapshot())).toMatchObject({ reason: 'malformed' });
  });

  it('rejects a snapshot whose run view disagrees with its run id', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    const store = storeFor(root);
    const written = await store.writeSnapshot(journal.replay());

    const run = written.snapshot.run;
    if (run === null) throw new Error('expected a run view');
    const tampered = {
      ...written.snapshot,
      run: { ...run, id: '00000000-0000-4000-8000-000000000000' },
    };
    await writeFile(store.path, JSON.stringify(tampered), 'utf8');

    expect(await rejection(store.readSnapshot())).toMatchObject({ reason: 'malformed' });
  });

  it('refuses to snapshot an empty journal', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });

    const error = await rejection(storeFor(root).writeSnapshot(journal.replay()));

    expect(error).toBeInstanceOf(JournalError);
    expect(error.code).toBe('invalid-input');
  });

  it('reports the directory sync outcome without failing on unsupported platforms', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);

    const result = await storeFor(root).writeSnapshot(journal.replay());

    expect(['synced', 'unsupported']).toContain(result.directorySync);
    expect(result.path.endsWith(SNAPSHOT_FILE_NAME)).toBe(true);
  });
});
