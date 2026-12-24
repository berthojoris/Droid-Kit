import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { CorruptJournalError, DuplicateEventError } from '../../src/index.js';

import {
  TempRoots,
  fixedClock,
  openJournal,
  readJournalLines,
  rejection,
  runCreatedDraft,
  runTransitionDraft,
} from './helpers.js';

const roots = new TempRoots();

afterEach(async () => {
  await roots.cleanup();
});

const JOURNAL = 'events.jsonl';

const seedTwoEvents = async (root: string): Promise<{ journalPath: string; valid: string }> => {
  const journal = await openJournal({ root });
  await journal.append(runCreatedDraft(), 0);
  await journal.append(runTransitionDraft('created', 'clarifying'), 1);
  return { journalPath: journal.path, valid: await readFile(journal.path, 'utf8') };
};

describe('corrupt tail quarantine', () => {
  it('quarantines a truncated final line and keeps the valid prefix', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    const partial = '{"schemaVersion":1,"eventId":"4f8d';
    await writeFile(journalPath, `${valid}${partial}`, 'utf8');

    const reopened = await openJournal({
      root,
      clock: fixedClock('2024-05-02T00:00:00.000Z'),
    });

    expect(reopened.readAll()).toHaveLength(2);
    expect(reopened.lastRevision).toBe(2);
    expect(reopened.quarantines).toHaveLength(1);
    const quarantine = reopened.quarantines[0];
    if (quarantine === undefined) throw new Error('expected a quarantine record');
    expect(quarantine.line).toBe(3);
    expect(quarantine.bytes).toBe(Buffer.byteLength(partial, 'utf8'));
    expect(quarantine.corruptPath).toContain('events.corrupt-2024-05-02T00-00-00.000Z.txt');
    expect(await readFile(quarantine.corruptPath, 'utf8')).toBe(partial);
    expect(await readFile(journalPath, 'utf8')).toBe(valid);

    const continued = await reopened.append(runTransitionDraft('clarifying', 'planning'), 2);
    expect(continued.event.revision).toBe(3);
    expect(await readJournalLines(journalPath)).toHaveLength(3);
  });

  it('quarantines a final line that is JSON but not a workflow event', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    const junk = '{"schemaVersion":1,"revision":3}\n';
    await writeFile(journalPath, `${valid}${junk}`, 'utf8');

    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toHaveLength(2);
    const quarantine = reopened.quarantines[0];
    if (quarantine === undefined) throw new Error('expected a quarantine record');
    expect(quarantine.line).toBe(3);
    expect(await readFile(quarantine.corruptPath, 'utf8')).toBe(junk);
  });

  it('quarantines a whitespace-only tail', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    await writeFile(journalPath, `${valid}   \n`, 'utf8');

    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toHaveLength(2);
    expect(reopened.quarantines).toHaveLength(1);
    expect(await readFile(journalPath, 'utf8')).toBe(valid);
  });

  it('quarantines the first line when the whole file is corrupt', async () => {
    const root = await roots.create();
    const journalPath = join(root, JOURNAL);
    await writeFile(journalPath, 'not a journal at all', 'utf8');

    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toEqual([]);
    expect(reopened.lastRevision).toBe(0);
    const quarantine = reopened.quarantines[0];
    if (quarantine === undefined) throw new Error('expected a quarantine record');
    expect(quarantine.line).toBe(1);
    expect(await readFile(quarantine.corruptPath, 'utf8')).toBe('not a journal at all');
    expect(await readFile(journalPath, 'utf8')).toBe('');
    await reopened.append(runCreatedDraft(), 0);
  });

  it('never overwrites an existing quarantine file', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    const clock = fixedClock('2024-05-02T00:00:00.000Z');

    await writeFile(journalPath, `${valid}first-junk`, 'utf8');
    const first = await openJournal({ root, clock });
    await writeFile(journalPath, `${valid}second-junk`, 'utf8');
    const second = await openJournal({ root, clock });

    const firstPath = first.quarantines[0]?.corruptPath;
    const secondPath = second.quarantines[0]?.corruptPath;
    expect(firstPath).toBeDefined();
    expect(secondPath).toBeDefined();
    expect(secondPath).not.toBe(firstPath);
    if (firstPath === undefined || secondPath === undefined) throw new Error('missing quarantine');
    expect(await readFile(firstPath, 'utf8')).toBe('first-junk');
    expect(await readFile(secondPath, 'utf8')).toBe('second-junk');
  });
});

describe('repair boundaries', () => {
  it('refuses an invalid middle line and does not rewrite the file', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    const lines = valid.split('\n').slice(0, -1);
    const corrupted = `${lines[0] as string}\nnot-json\n${lines[1] as string}\n`;
    await writeFile(journalPath, corrupted, 'utf8');

    const error = await rejection(openJournal({ root }));

    expect(error).toBeInstanceOf(CorruptJournalError);
    expect(error).toMatchObject({ code: 'corrupt-journal', line: 2, reason: 'invalid-json' });
    expect(await readFile(journalPath, 'utf8')).toBe(corrupted);
    const files = await readdir(root);
    expect(files.filter((name) => name.startsWith('events.corrupt-'))).toEqual([]);
  });

  it('refuses a journal that mixes run ids and does not rewrite it', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    const lines = valid.split('\n').slice(0, -1);
    const second = JSON.parse(lines[1] ?? '{}') as Record<string, unknown>;
    const mixed = `${lines[0] as string}\n${JSON.stringify({
      ...second,
      runId: '00000000-0000-4000-8000-000000000000',
    })}\n`;
    await writeFile(journalPath, mixed, 'utf8');

    const error = await rejection(openJournal({ root }));

    expect(error).toBeInstanceOf(CorruptJournalError);
    expect(error).toMatchObject({ code: 'corrupt-journal', line: 2, reason: 'run-id-mismatch' });
    expect(await readFile(journalPath, 'utf8')).toBe(mixed);
  });

  it('refuses a duplicate event id already on disk', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    const lines = valid.split('\n').slice(0, -1);
    const first = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    const second = JSON.parse(lines[1] ?? '{}') as Record<string, unknown>;
    const duplicated = `${lines[0] as string}\n${JSON.stringify({ ...second, eventId: first['eventId'] as string })}\n`;
    await writeFile(journalPath, duplicated, 'utf8');

    const error = await rejection(openJournal({ root }));

    expect(error).toBeInstanceOf(DuplicateEventError);
    expect(error).toMatchObject({ code: 'duplicate-event', line: 2 });
    expect(await readFile(journalPath, 'utf8')).toBe(duplicated);
  });
});

describe('trailing newline handling', () => {
  it('accepts a valid last line without a trailing newline and normalizes on append', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    await writeFile(journalPath, valid.trimEnd(), 'utf8');

    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toHaveLength(2);
    expect(reopened.quarantines).toEqual([]);
    await reopened.append(runTransitionDraft('clarifying', 'planning'), 2);

    const text = await readFile(journalPath, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    const lines = await readJournalLines(journalPath);
    expect(lines.map((event) => event.revision)).toEqual([1, 2, 3]);
    expect((await openJournal({ root })).lastRevision).toBe(3);
  });

  it('tolerates extra trailing blank lines', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    await writeFile(journalPath, `${valid}\n\n`, 'utf8');

    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toHaveLength(2);
    expect(reopened.quarantines).toEqual([]);
  });

  it('tolerates CRLF line endings on read', async () => {
    const root = await roots.create();
    const { journalPath, valid } = await seedTwoEvents(root);
    await writeFile(journalPath, valid.replaceAll('\n', '\r\n'), 'utf8');

    const reopened = await openJournal({ root });

    expect(reopened.readAll()).toHaveLength(2);
    expect(reopened.quarantines).toEqual([]);
  });
});
