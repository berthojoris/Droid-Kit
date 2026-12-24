import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  EventJournal,
  JournalIoError,
  SnapshotStore,
  canonicalJson,
  type WorkflowEvent,
} from '../../src/index.js';

import { FakeJournalFs } from './fake-journal-fs.js';
import { openJournal, rejection, runCreatedDraft, runTransitionDraft } from './helpers.js';

const ROOT = resolve('/fake/runs/run-1');

const seed = async (fs: FakeJournalFs): Promise<EventJournal> => {
  const journal = await openJournal({ root: ROOT, fs });
  await journal.append(runCreatedDraft(), 0);
  return journal;
};

describe('filesystem contract with a fake port', () => {
  it('flushes the events file on every append', async () => {
    const fs = new FakeJournalFs();
    const journal = await openJournal({ root: ROOT, fs });

    await journal.append(runCreatedDraft(), 0);
    await journal.append(runTransitionDraft('created', 'clarifying'), 1);

    expect(fs.syncedFiles.filter((path) => path === join(ROOT, 'events.jsonl'))).toHaveLength(2);
    expect(fs.syncedDirectories).toEqual([]);
    expect(fs.renames).toEqual([]);
  });

  it('flushes the temp snapshot file before renaming it into place', async () => {
    const fs = new FakeJournalFs();
    const journal = await seed(fs);
    const store = new SnapshotStore({ root: ROOT, fs });

    const result = await store.writeSnapshot(journal.replay());

    const tempSynced = fs.syncedFiles.filter((path) => path.endsWith('.tmp'));
    expect(tempSynced).toHaveLength(1);
    expect(tempSynced[0]?.startsWith(`${join(ROOT, 'snapshot.json')}.`)).toBe(true);
    expect(fs.renames).toHaveLength(1);
    expect(fs.renames[0]?.to).toBe(join(ROOT, 'snapshot.json'));
    expect(fs.syncedDirectories).toEqual([ROOT]);
    expect(result.directorySync).toBe('synced');
    expect(fs.files.has(tempSynced[0] as string)).toBe(false);
  });

  it('marks the journal indeterminate after a torn append and quarantines it on reopen', async () => {
    const fs = new FakeJournalFs();
    const journal = await openJournal({ root: ROOT, fs });
    await journal.append(runCreatedDraft(), 0);
    const before = fs.files.get(join(ROOT, 'events.jsonl'));
    fs.appendFailure = { bytesBeforeFailure: 12, error: new Error('simulated power loss') };

    const error = await rejection(journal.append(runTransitionDraft('created', 'clarifying'), 1));

    expect(error).toBeInstanceOf(JournalIoError);
    expect(error.code).toBe('io');
    expect(journal.lastRevision).toBe(1);
    expect(fs.files.get(join(ROOT, 'events.jsonl'))).not.toBe(before);

    const poisoned = await rejection(
      journal.append(runTransitionDraft('created', 'clarifying'), 1),
    );
    expect(poisoned.code).toBe('io');

    const reopened = await openJournal({ root: ROOT, fs });
    expect(reopened.readAll()).toHaveLength(1);
    expect(reopened.quarantines).toHaveLength(1);
    expect(fs.files.get(join(ROOT, 'events.jsonl'))).toBe(before);
    const continued = await reopened.append(runTransitionDraft('created', 'clarifying'), 1);
    expect(continued.event.revision).toBe(2);
  });

  it('surfaces a write failure as a typed io error', async () => {
    const fs = new FakeJournalFs();
    const journal = await seed(fs);
    const store = new SnapshotStore({ root: ROOT, fs });
    fs.writeFailure = new Error('disk on fire');

    const error = await rejection(store.writeSnapshot(journal.replay()));

    expect(error).toBeInstanceOf(JournalIoError);
    expect(error.code).toBe('io');
  });

  it('keeps the canonical line free of undefined members', async () => {
    const fs = new FakeJournalFs();
    const journal = await openJournal({ root: ROOT, fs });
    await journal.append(runCreatedDraft(), 0);

    const text = fs.files.get(join(ROOT, 'events.jsonl')) ?? '';
    const line = text.trimEnd();
    const parsed = JSON.parse(line) as WorkflowEvent & Record<string, unknown>;

    expect(line).toBe(canonicalJson(parsed));
    expect(Object.keys(parsed).sort()).toEqual([
      'actor',
      'at',
      'eventId',
      'payload',
      'revision',
      'runId',
      'schemaVersion',
      'type',
    ]);
  });
});
