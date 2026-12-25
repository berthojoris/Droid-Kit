import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { run, type CliIo } from '../src/index.js';

const roots: string[] = [];

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'dk-cli-mission-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface Capture {
  readonly io: CliIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
}

const capture = (): Capture => {
  let out = '';
  let err = '';
  return {
    io: { writeOut: (text) => (out += text), writeErr: (text) => (err += text) },
    stdout: () => out,
    stderr: () => err,
  };
};

const MD = [
  '# Delivery',
  '',
  '- [ ] First task',
  '  Do the first thing.',
  '- [ ] Second task',
].join('\n');

const writeMission = async (root: string, text = MD): Promise<string> => {
  const file = path.join(root, 'mission.md');
  await writeFile(file, text);
  return file;
};

const plan = async (
  root: string,
  file: string,
  extra: readonly string[] = [],
): Promise<{
  readonly result: { stdout: string; stderr: string };
  readonly code: number;
  readonly record: { missionId: string; status: string; revision: number; approved: boolean };
}> => {
  const output = capture();
  const code = await run(
    ['mission', 'plan', '--project', root, '--file', file, '--json', ...extra],
    output.io,
  );
  return {
    result: { stdout: output.stdout(), stderr: output.stderr() },
    code,
    record: JSON.parse(output.stdout()) as {
      missionId: string;
      status: string;
      revision: number;
      approved: boolean;
    },
  };
};

describe('mission cli', () => {
  it('plans, approves, lists a dry run, and blocks live execution', async () => {
    const root = await tempRoot();
    const file = await writeMission(root);
    const planned = await plan(root, file);
    expect(planned.code).toBe(0);
    expect(planned.result.stderr).toBe('');
    expect(planned.record).toMatchObject({ status: 'planned', approved: false });
    const id = planned.record.missionId;

    const status = capture();
    expect(await run(['mission', 'status', id, '--project', root, '--json'], status.io)).toBe(0);
    expect(JSON.parse(status.stdout())).toMatchObject({ missionId: id, status: 'planned' });

    const dry = capture();
    expect(
      await run(['mission', 'run', id, '--project', root, '--dry-run', '--json'], dry.io),
    ).toBe(0);
    expect(JSON.parse(dry.stdout())).toMatchObject({
      dryRun: true,
      executedTaskIds: ['T001', 'T002'],
    });

    const unapproved = capture();
    const unapprovedPlan = await plan(root, await writeMission(root, MD));
    expect(
      await run(
        ['mission', 'run', unapprovedPlan.record.missionId, '--project', root, '--json'],
        unapproved.io,
      ),
    ).toBe(3);
    expect(JSON.parse(unapproved.stderr())).toMatchObject({
      error: { code: 'blocked' },
    });

    const approve = capture();
    expect(await run(['mission', 'approve', id, '--project', root, '--json'], approve.io)).toBe(0);
    expect(JSON.parse(approve.stdout())).toMatchObject({ approved: true });
  });

  it('marks and reruns with explicit state guards', async () => {
    const root = await tempRoot();
    const file = await writeMission(root);
    const planned = await plan(root, file);
    const id = planned.record.missionId;

    const mark = capture();
    expect(
      await run(
        [
          'mission',
          'mark',
          id,
          '--task',
          'T001',
          '--status',
          'completed',
          '--project',
          root,
          '--json',
        ],
        mark.io,
      ),
    ).toBe(0);
    const marked = JSON.parse(mark.stdout()) as { counts: { completed: number }; tasks: unknown[] };
    expect(marked.counts.completed).toBe(1);

    const rerun = capture();
    expect(
      await run(['mission', 'rerun', id, '--task', 'T001', '--project', root, '--json'], rerun.io),
    ).toBe(3);
    expect(JSON.parse(rerun.stderr())).toMatchObject({ error: { code: 'blocked' } });

    const badStatus = capture();
    expect(
      await run(
        ['mission', 'mark', id, '--task', 'T002', '--status', 'pending', '--project', root],
        badStatus.io,
      ),
    ).toBe(2);
  });

  it('resolves a prefix and rejects an ambiguous or missing mission', async () => {
    const root = await tempRoot();
    const file = await writeMission(root);
    const first = await plan(root, file);
    await plan(root, file);

    const prefix = capture();
    const prefixResult = await run(
      ['mission', 'status', first.record.missionId.slice(0, 8), '--project', root, '--json'],
      prefix.io,
    );
    expect(prefixResult).toBe(0);
    expect(JSON.parse(prefix.stdout())).toMatchObject({ missionId: first.record.missionId });

    const ambiguous = capture();
    expect(await run(['mission', 'status', '--project', root, '--json'], ambiguous.io)).toBe(7);
    const ambiguousError = JSON.parse(ambiguous.stderr()) as {
      error: { code: string; candidates?: unknown };
    };
    expect(ambiguousError.error.code).toBe('ambiguous');
    expect(Array.isArray(ambiguousError.error.candidates)).toBe(true);

    const missing = capture();
    expect(
      await run(['mission', 'status', 'm-doesnotexist', '--project', root, '--json'], missing.io),
    ).toBe(3);
    expect(JSON.parse(missing.stderr())).toMatchObject({ error: { code: 'not-found' } });
  });

  it('keeps status reads side-effect free and rejects unsafe input paths', async () => {
    const root = await tempRoot();
    const missing = capture();
    expect(await run(['mission', 'status', '--project', root, '--json'], missing.io)).toBe(3);
    expect(JSON.parse(missing.stderr())).toMatchObject({ error: { code: 'not-found' } });
    await expect(readFile(path.join(root, '.dk'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    const outside = await tempRoot();
    const outsideFile = await writeMission(outside);
    const rejected = capture();
    expect(
      await run(
        ['mission', 'plan', '--project', root, '--file', outsideFile, '--json'],
        rejected.io,
      ),
    ).toBe(2);
    expect(JSON.parse(rejected.stderr())).toMatchObject({ error: { code: 'invalid-input' } });

    const link = path.join(root, 'linked.md');
    await symlink(outsideFile, link);
    const linked = capture();
    expect(
      await run(['mission', 'plan', '--project', root, '--file', link, '--json'], linked.io),
    ).toBe(2);
    expect(JSON.parse(linked.stderr())).toMatchObject({ error: { code: 'invalid-input' } });
  });

  it('rejects an oversized input before creating mission state', async () => {
    const root = await tempRoot();
    const file = path.join(root, 'large.md');
    await writeFile(file, `${MD}\n${'x'.repeat(262_144)}`);
    const result = capture();
    expect(
      await run(['mission', 'plan', '--project', root, '--file', file, '--json'], result.io),
    ).toBe(2);
    expect(JSON.parse(result.stderr())).toMatchObject({ error: { code: 'invalid-input' } });
    await expect(readFile(path.join(root, '.dk', 'missions'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects flags that do not belong to the selected action', async () => {
    const root = await tempRoot();
    const file = await writeMission(root);
    const planned = await plan(root, file);
    const id = planned.record.missionId;

    for (const args of [
      ['mission', 'mark', id, '--task', 'T001', '--status', 'completed', '--dry-run'],
      ['mission', 'approve', id, '--dry-run'],
      ['mission', 'status', id, '--approve'],
      ['mission', 'plan', '--file', file, '--dry-run'],
    ]) {
      const result = capture();
      expect(await run([...args, '--project', root, '--json'], result.io)).toBe(2);
      expect(JSON.parse(result.stderr())).toMatchObject({ error: { code: 'invalid-input' } });
    }
    const status = capture();
    expect(await run(['mission', 'status', id, '--project', root, '--json'], status.io)).toBe(0);
    expect(JSON.parse(status.stdout())).toMatchObject({
      missionId: id,
      approved: false,
      counts: { completed: 0, pending: 2 },
    });
  });

  it('supports plan approval, help, and the resume dry-run alias', async () => {
    const root = await tempRoot();
    const file = await writeMission(root);
    const help = capture();
    expect(await run(['mission', '--help'], help.io)).toBe(0);
    expect(help.stdout()).toContain('dk mission plan');

    const planned = await plan(root, file, ['--approve']);
    expect(planned.record.approved).toBe(true);
    const resume = capture();
    expect(
      await run(
        ['mission', 'resume', planned.record.missionId, '--project', root, '--dry-run', '--json'],
        resume.io,
      ),
    ).toBe(0);
    expect(JSON.parse(resume.stdout())).toMatchObject({
      dryRun: true,
      executedTaskIds: ['T001', 'T002'],
    });
    const prevCmd = process.env['DK_MISSION_EXEC_COMMAND'];
    process.env['DK_MISSION_EXEC_COMMAND'] = 'dk-nonexistent-droid-binary-test';
    try {
      const live = capture();
      expect(
        await run(
          ['mission', 'resume', planned.record.missionId, '--project', root, '--json'],
          live.io,
        ),
      ).toBe(1);
      expect(JSON.parse(live.stdout())).toMatchObject({ status: 'blocked' });
    } finally {
      if (prevCmd === undefined) delete process.env['DK_MISSION_EXEC_COMMAND'];
      else process.env['DK_MISSION_EXEC_COMMAND'] = prevCmd;
    }
  });

  it('reports malformed input without creating mission state', async () => {
    const root = await tempRoot();
    await mkdir(path.join(root, 'nested'));
    const file = path.join(root, 'nested', 'bad.json');
    await writeFile(file, '{"schemaVersion":1,"tasks":[]}');
    const result = capture();
    expect(
      await run(['mission', 'plan', '--project', root, '--file', file, '--json'], result.io),
    ).toBe(2);
    expect(JSON.parse(result.stderr())).toMatchObject({ error: { code: 'invalid-input' } });
    await expect(readFile(path.join(root, '.dk', 'missions'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
