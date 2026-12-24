import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DuplicateEventError,
  EventJournal,
  JournalError,
  NodeJournalFs,
  RevisionMismatchError,
  canonicalJson,
  eventContentHash,
  type WorkflowEventDraft,
} from '../../src/index.js';

import {
  TempRoots,
  evidenceRecordedDraft,
  fixedClock,
  openJournal,
  planUpdatedDraft,
  readJournalLines,
  rejection,
  runCreatedDraft,
  runTransitionDraft,
  sequentialEventIds,
  taskCreatedDraft,
  workerStartedDraft,
} from './helpers.js';

const roots = new TempRoots();

afterEach(async () => {
  await roots.cleanup();
});

const asDraft = (value: Record<string, unknown>): WorkflowEventDraft => value as WorkflowEventDraft;

const replaceLine = async (
  path: string,
  lineIndex: number,
  patch: Record<string, unknown>,
): Promise<string> => {
  const text = await readFile(path, 'utf8');
  const lines = text.split('\n').slice(0, -1);
  const current = JSON.parse(lines[lineIndex] ?? '{}') as Record<string, unknown>;
  lines[lineIndex] = JSON.stringify({ ...current, ...patch });
  const rewritten = `${lines.join('\n')}\n`;
  await writeFile(path, rewritten, 'utf8');
  return rewritten;
};

describe('EventJournal append', () => {
  it('opens a missing journal as an empty one', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });

    expect(journal.readAll()).toEqual([]);
    expect(journal.lastRevision).toBe(0);
    expect(journal.lastHash).toBeUndefined();
    expect(journal.quarantines).toEqual([]);
    expect(journal.replay()).toMatchObject({
      runId: null,
      revision: 0,
      run: null,
      tasks: [],
      planRevision: 0,
    });
  });

  it('creates the journal directory when it does not exist', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root: join(root, 'runs', 'run-1') });

    await journal.append(runCreatedDraft(), 0);

    expect(await readJournalLines(journal.path)).toHaveLength(1);
  });

  it('writes revision 1 without prevHash and chains each later event', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });

    const first = await journal.append(runCreatedDraft(), 0);
    const second = await journal.append(runTransitionDraft('created', 'clarifying'), 1);

    expect(first.event.revision).toBe(1);
    expect(first.event.prevHash).toBeUndefined();
    expect(first.hash).toBe(eventContentHash(first.event));
    expect(second.event.revision).toBe(2);
    expect(second.event.prevHash).toBe(first.hash);

    const lines = await readJournalLines(journal.path);
    const [firstLine, secondLine] = lines;
    if (firstLine === undefined || secondLine === undefined) throw new Error('expected two lines');
    expect(lines.map((event) => event.revision)).toEqual([1, 2]);
    expect(secondLine.prevHash).toBe(eventContentHash(firstLine));
    expect(journal.lastHash).toBe(second.hash);
  });

  it('writes one canonical JSON object per line', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    await journal.append(runTransitionDraft('created', 'clarifying'), 1);

    const text = await readFile(journal.path, 'utf8');
    const lines = text.split('\n');

    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('');
    for (const line of lines.slice(0, 2)) {
      expect(line).toBe(canonicalJson(JSON.parse(line) as unknown));
    }
  });

  it('refuses a stale expectedRevision without touching the file', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    const before = await readFile(journal.path, 'utf8');

    const error = await rejection(journal.append(runTransitionDraft('created', 'clarifying'), 0));

    expect(error).toBeInstanceOf(RevisionMismatchError);
    expect(error.code).toBe('revision-mismatch');
    expect(error).toMatchObject({ expectedRevision: 0, actualRevision: 1 });
    expect(await readFile(journal.path, 'utf8')).toBe(before);
    expect(journal.lastRevision).toBe(1);
  });

  it('refuses a duplicate event id without writing', async () => {
    const root = await roots.create();
    const eventId = '11111111-2222-4333-8444-555555555555';
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(eventId), 0);
    const before = await readFile(journal.path, 'utf8');

    const error = await rejection(
      journal.append(runTransitionDraft('created', 'clarifying', eventId), 1),
    );

    expect(error).toBeInstanceOf(DuplicateEventError);
    expect(error.code).toBe('duplicate-event');
    expect(error.eventId).toBe(eventId);
    expect(await readFile(journal.path, 'utf8')).toBe(before);
  });

  it('refuses an event for a different run without writing', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    const before = await readFile(journal.path, 'utf8');
    const foreign = asDraft({
      ...runTransitionDraft('created', 'clarifying'),
      runId: '00000000-0000-4000-8000-000000000000',
    });

    const error = await rejection(journal.append(foreign, 1));

    expect(error).toBeInstanceOf(JournalError);
    expect(error.code).toBe('invalid-input');
    expect(await readFile(journal.path, 'utf8')).toBe(before);
  });

  it('refuses an invalid payload without touching the file', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    const before = await readFile(journal.path, 'utf8');

    const invalidPayload = asDraft({
      type: 'run.transitioned',
      runId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      actor: 'leader',
      payload: { from: 'created', to: 'not-a-status' },
    });
    const error = await rejection(journal.append(invalidPayload, 1));

    expect(error).toBeInstanceOf(JournalError);
    expect(error.code).toBe('invalid-input');
    expect(await readFile(journal.path, 'utf8')).toBe(before);
  });

  it('refuses a draft that sets journal-owned fields', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });

    for (const field of ['schemaVersion', 'revision', 'prevHash']) {
      const draft = asDraft({ ...runCreatedDraft(), [field]: 1 });
      const error = await rejection(journal.append(draft, 0));
      expect(error.code).toBe('invalid-input');
      expect(error.message).toContain(field);
    }

    expect(await readFile(journal.path, 'utf8').catch(() => undefined)).toBeUndefined();
  });

  it('refuses a non-integer expectedRevision', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });

    expect((await rejection(journal.append(runCreatedDraft(), 1.5))).code).toBe('invalid-input');
    expect((await rejection(journal.append(runCreatedDraft(), -1))).code).toBe('invalid-input');
  });

  it('refuses a relative root', async () => {
    await expect(
      EventJournal.open({ root: 'runs/run-1', fs: new NodeJournalFs() }),
    ).rejects.toBeInstanceOf(JournalError);
  });

  it('serializes concurrent appends into contiguous unique revisions', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root, newEventId: sequentialEventIds() });

    const appended = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        journal.append(
          index === 0 ? runCreatedDraft() : runTransitionDraft('created', 'clarifying'),
          index,
        ),
      ),
    );

    expect(appended.map((entry) => entry.event.revision)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect(new Set(appended.map((entry) => entry.event.eventId)).size).toBe(12);

    const lines = await readJournalLines(journal.path);
    expect(lines).toHaveLength(12);
    const reopened = await openJournal({ root });
    expect(reopened.lastRevision).toBe(12);
  });

  it('continues appending after a rejected attempt', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);

    await rejection(journal.append(runTransitionDraft('created', 'clarifying'), 4));
    const next = await journal.append(runTransitionDraft('created', 'clarifying'), 1);

    expect(next.event.revision).toBe(2);
    expect(await readJournalLines(journal.path)).toHaveLength(2);
  });
});

describe('EventJournal reopen', () => {
  it('replays the same projection from disk', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root, clock: fixedClock('2024-05-01T10:00:00.000Z') });
    await journal.append(runCreatedDraft(), 0);
    await journal.append(planUpdatedDraft(1), 1);
    await journal.append(taskCreatedDraft('T008-journal'), 2);
    await journal.append(evidenceRecordedDraft('ev-0001'), 3);
    await journal.append(workerStartedDraft('agent-1', 'T008-journal'), 4);

    const projected = journal.replay();
    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toEqual(journal.readAll());
    expect(reopened.replay()).toEqual(projected);
    expect(projected).toMatchObject({
      runId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      revision: 5,
      planRevision: 1,
      evidenceIds: ['ev-0001'],
      agentIds: ['agent-1'],
    });
    expect(projected.tasks.map((task) => task.id)).toEqual(['T008-journal']);
    expect(projected.run?.status).toBe('created');
    expect(projected.lastEventHash).toBe(journal.lastHash);
  });

  it('sees an event written by an earlier process (crash after append)', async () => {
    const root = await roots.create();
    const writer = await openJournal({ root });
    const appended = await writer.append(runCreatedDraft(), 0);

    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toEqual([appended.event]);
    expect(reopened.lastHash).toBe(appended.hash);
  });

  it('refuses a handle whose file was advanced by another writer (crash before append)', async () => {
    const root = await roots.create();
    const first = await openJournal({ root });
    const stale = await openJournal({ root });

    await first.append(runCreatedDraft(), 0);
    const before = await readFile(first.path, 'utf8');

    const error = await rejection(stale.append(runTransitionDraft('created', 'clarifying'), 0));

    expect(error).toBeInstanceOf(RevisionMismatchError);
    expect(error).toMatchObject({ reason: 'external-change' });
    expect(await readFile(first.path, 'utf8')).toBe(before);

    const reconciled = await openJournal({ root });
    expect(reconciled.lastRevision).toBe(1);
    const continued = await reconciled.append(runTransitionDraft('created', 'clarifying'), 1);
    expect(continued.event.revision).toBe(2);
  });

  it('rejects a broken hash chain', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    await journal.append(runTransitionDraft('created', 'clarifying'), 1);

    const tampered = await replaceLine(journal.path, 1, {
      prevHash: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    });
    const error = await rejection(openJournal({ root }));

    expect(error).toMatchObject({ code: 'corrupt-journal', reason: 'hash-chain', line: 2 });
    expect(await readFile(journal.path, 'utf8')).toBe(tampered);
  });

  it('rejects a non-contiguous revision', async () => {
    const root = await roots.create();
    const journal = await openJournal({ root });
    await journal.append(runCreatedDraft(), 0);
    await journal.append(runTransitionDraft('created', 'clarifying'), 1);

    await replaceLine(journal.path, 1, { revision: 5 });
    const error = await rejection(openJournal({ root }));

    expect(error).toMatchObject({ code: 'corrupt-journal', reason: 'revision-sequence', line: 2 });
  });
});
