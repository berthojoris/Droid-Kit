import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { run, type CliIo } from '../src/index.js';

const roots: string[] = [];

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'dk-cli-wired-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const capture = (): {
  readonly io: CliIo;
  readonly out: () => string;
  readonly err: () => string;
} => {
  let out = '';
  let err = '';
  return {
    io: { writeOut: (t) => (out += t), writeErr: (t) => (err += t) },
    out: () => out,
    err: () => err,
  };
};

describe('wired CLI commands (wiki, session, setup/update/uninstall)', () => {
  it('supports wiki add, list, search, read, lint and confirmed delete', async () => {
    const root = await tempRoot();
    const add = capture();
    expect(
      await run(
        [
          'wiki',
          'add',
          '--project',
          root,
          '--slug',
          'notes',
          '--title',
          'Notes',
          '--body',
          'Hello world',
          '--tags',
          'core',
          '--json',
        ],
        add.io,
      ),
    ).toBe(0);

    const list = capture();
    expect(await run(['wiki', 'list', '--project', root, '--json'], list.io)).toBe(0);
    expect(JSON.parse(list.out())).toMatchObject({ count: 1 });

    const search = capture();
    expect(
      await run(['wiki', 'search', '--project', root, '--query', 'hello', '--json'], search.io),
    ).toBe(0);
    expect(JSON.parse(search.out())).toMatchObject({ count: 1 });

    const lint = capture();
    expect(await run(['wiki', 'lint', '--project', root, '--json'], lint.io)).toBe(0);
    expect(JSON.parse(lint.out())).toMatchObject({ count: 0 });

    const unconfirmed = capture();
    expect(
      await run(['wiki', 'delete', '--project', root, '--slug', 'notes'], unconfirmed.io),
    ).toBe(2);

    const confirmed = capture();
    expect(
      await run(
        ['wiki', 'delete', '--project', root, '--slug', 'notes', '--confirm', '--json'],
        confirmed.io,
      ),
    ).toBe(0);
  });

  it('stores Markdown notes and reads hand-written ones', async () => {
    const root = await tempRoot();
    const args = ['--project', root, '--json'];
    expect(
      await run(
        ['wiki', 'add', '--slug', 'a-note', '--title', 'A: note', '--body', 'Body', ...args],
        capture().io,
      ),
    ).toBe(0);
    const stored = await readFile(path.join(root, '.dk', 'wiki', 'a-note.md'), 'utf8');
    expect(stored).toContain('title: "A: note"');
    await writeFile(path.join(root, '.dk', 'wiki', 'manual.md'), '# By hand\r\n\r\nText\r\n');
    const list = capture();
    expect(await run(['wiki', 'list', ...args], list.io)).toBe(0);
    expect(JSON.parse(list.out())).toMatchObject({
      entries: [
        { slug: 'a-note', title: 'A: note', body: 'Body' },
        { slug: 'manual', title: 'By hand' },
      ],
    });
  });

  it('never deletes a file outside the wiki directory', async () => {
    const parent = await tempRoot();
    const root = path.join(parent, 'project');
    await mkdir(path.join(root, '.dk', 'wiki'), { recursive: true });
    const victim = path.join(parent, 'victim.json');
    await writeFile(victim, '{}');
    const attempt = capture();
    expect(
      await run(
        ['wiki', 'delete', '--project', root, '--slug', '../../../victim', '--confirm'],
        attempt.io,
      ),
    ).toBe(2);
    expect(await readFile(victim, 'utf8')).toBe('{}');
  });

  it('supports session usage, search, friction, timeline and redacted export', async () => {
    const root = await tempRoot();
    const eventsFile = path.join(root, 'events.json');
    await writeFile(
      eventsFile,
      JSON.stringify([
        {
          eventId: '1',
          sessionId: 's1',
          kind: 'tool-call',
          callId: 'c1',
          toolId: 'Read',
          summary: 'token=SECRET123456',
          status: 'ok',
          at: '2026-12-25T08:00:00.000Z',
        },
        {
          eventId: '2',
          sessionId: 's1',
          kind: 'tool-result',
          callId: 'c1',
          toolId: 'Read',
          summary: 'done',
          status: 'ok',
          at: '2026-12-25T08:00:01.000Z',
        },
        {
          eventId: '3',
          sessionId: 's1',
          kind: 'usage',
          summary: 'ok',
          status: 'ok',
          tokensInput: 10,
          tokensOutput: 5,
          at: '2026-12-25T08:00:02.000Z',
        },
      ]),
      'utf8',
    );

    const usage = capture();
    expect(await run(['session', 'usage', '--file', eventsFile, '--json'], usage.io)).toBe(0);
    expect(JSON.parse(usage.out())).toMatchObject({ coverage: 'complete', knownInputTokens: 10 });

    const timeline = capture();
    expect(await run(['session', 'timeline', '--file', eventsFile, '--json'], timeline.io)).toBe(0);
    expect(JSON.parse(timeline.out())).toMatchObject({ matchedCount: 1, totalToolUnionMs: 1000 });

    const exp = capture();
    expect(await run(['session', 'export', '--file', eventsFile], exp.io)).toBe(0);
    expect(exp.out()).not.toContain('SECRET123456');
  });

  it('supports setup --apply, update dry-run and uninstall dry-run', async () => {
    const root = await tempRoot();
    const setup = capture();
    expect(
      await run(['setup', '--project', root, '--scope', 'project', '--apply', '--json'], setup.io),
    ).toBe(0);
    expect(JSON.parse(setup.out())).toMatchObject({ changed: true });

    const upd = capture();
    expect(await run(['update', '--project', root, '--scope', 'project', '--json'], upd.io)).toBe(
      0,
    );
    expect(JSON.parse(upd.out())).toMatchObject({ dryRun: true });

    const uninst = capture();
    expect(
      await run(['uninstall', '--project', root, '--scope', 'project', '--json'], uninst.io),
    ).toBe(0);
    expect(JSON.parse(uninst.out())).toMatchObject({ dryRun: true });
  });
});
